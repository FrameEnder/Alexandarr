pub mod evidence;
pub mod names;
pub mod providers;

use crate::{art, db::now, error::Res, games, App};
use evidence::Evidence;
use providers::{ArtOption, Candidate, Details, Trailer};
use rusqlite::{params, OptionalExtension};
use std::collections::HashSet;

/// At or above this score a match is applied without asking.
const SURE: f64 = 0.88;

struct Game { title: String, platform: String, provider: Option<String>, provider_id: Option<String>, locked: HashSet<String>, ev: Evidence, state: String }

fn load(app: &App, id: i64) -> Res<Option<Game>> {
    Ok(app.db.get().query_row("SELECT title,platform,provider,provider_id,locked,evidence,meta_state FROM games WHERE id=?", [id], |r| Ok(Game {
        title: r.get(0)?, platform: r.get(1)?, provider: r.get(2)?, provider_id: r.get(3)?, locked: serde_json::from_str(&r.get::<_, String>(4)?).unwrap_or_default(),
        ev: serde_json::from_str(&r.get::<_, String>(5)?).unwrap_or_default(), state: r.get(6)? })).optional()?)
}

pub async fn worker(app: App, mut rx: tokio::sync::mpsc::UnboundedReceiver<i64>) {
    while let Some(id) = rx.recv().await {
        // One bad game must never stop the queue.
        let a = app.clone();
        let r = tokio::spawn(async move { tokio::time::timeout(std::time::Duration::from_secs(600), run(&a, id)).await }).await;
        let err = match r { Ok(Ok(Ok(()))) => None, Ok(Ok(Err(e))) => Some(e.message), Ok(Err(_)) => Some("Looking this game up took too long.".into()), Err(e) => Some(format!("Lookup failed: {e}")) };
        if let Some(m) = err {
            tracing::warn!("metadata for game {id}: {m}");
            let _ = app.db.get().execute("UPDATE games SET meta_state='error', meta_note=? WHERE id=? AND meta_state<>'matched'", params![m, id]);
        }
    }
}

pub async fn run(app: &App, id: i64) -> Res<()> {
    let Some(mut g) = load(app, id)? else { return Ok(()) };
    if !g.ev.ready {
        let v = app.db.get().query_row("SELECT id,root,name,kind FROM versions WHERE game_id=? ORDER BY id LIMIT 1", [id],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))).optional()?;
        if let Some((vid, root, name, kind)) = v {
            let files = app.db.get().prepare("SELECT path,size FROM version_files WHERE version_id=?")?.query_map([vid], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as u64)))?.collect::<Result<Vec<_>, _>>()?;
            let (root, plat, set) = (app.cfg.library.join(root), g.platform.clone(), g.ev.platform_set);
            g.ev = tokio::task::spawn_blocking(move || evidence::gather(&root, &name, &kind, &files, set, &plat)).await?;
            if !g.ev.platform_set { g.platform = g.ev.platform.clone(); }
            app.db.get().execute("UPDATE games SET evidence=?, platform=? WHERE id=?", params![serde_json::to_string(&g.ev)?, g.platform, id])?;
        }
    }
    let p = app.providers();
    let pc = names::is_pc(&g.platform);
    let mut titles = vec![g.title.clone()];
    titles.extend(g.ev.titles.iter().cloned());
    let mut errors = 0;
    let mut note = String::new();
    let mut found: Vec<Details> = vec![];

    // 1. Someone already chose the match.
    let chosen = match (&g.provider, &g.provider_id) { (Some(a), Some(b)) => Some((a.clone(), b.clone())), _ => None };
    if let Some((a, b)) = &chosen {
        match p.details(a, b).await { Ok(d) => { note = format!("Matched on {}", pretty(a)); found.push(d) } Err(e) => { tracing::warn!("{a} {b}: {e:#}"); errors += 1; } }
    }
    // 2. The files name the game exactly.
    if found.is_empty() && chosen.is_none() {
        if let Some(i) = g.ev.steam_appid { match p.details("steam", &i.to_string()).await { Ok(d) => { note = "Matched by the Steam app ID in the files".into(); found.push(d) } Err(e) => { tracing::warn!("steam {i}: {e:#}"); errors += 1; } } }
        if let (true, Some(i)) = (found.is_empty(), g.ev.gog_id) { match p.details("gog", &i.to_string()).await { Ok(d) => { note = "Matched by the GOG ID in the files".into(); found.push(d) } Err(e) => { tracing::warn!("gog {i}: {e:#}"); errors += 1; } } }
        if !g.ev.sha1.is_empty() {
            match p.hasheous(&g.ev.md5, &g.ev.sha1).await {
                Ok(Some((name, igdb))) => {
                    note = "Identified by the ROM's hash".into();
                    titles.insert(0, name.clone());
                    if let (Some(i), true) = (igdb, p.igdb.is_some()) { if let Ok(d) = p.details("igdb", &i.to_string()).await { found.push(d); } }
                }
                Ok(None) => {}
                Err(e) => { tracing::warn!("hasheous: {e:#}"); errors += 1; }
            }
        }
    }
    // 3. Search by title.
    let mut best: Option<Candidate> = None;
    if found.is_empty() && chosen.is_none() {
        let order: Vec<&str> = if pc { p.enabled() } else { ["igdb", "rawg", "steam", "wikipedia"].into_iter().filter(|x| p.enabled().contains(x) && (*x != "steam" || names::is_modern(&g.platform))).collect() };
        'search: for t in titles.iter().take(4) {
            for (rank, prov) in order.iter().enumerate() {
                match p.search(prov, t, &g.platform).await {
                    Ok(v) => for mut c in v {
                        c.score -= rank as f64 * 0.005;
                        if best.as_ref().is_none_or(|b| c.score > b.score) { best = Some(c); }
                    },
                    Err(e) => { tracing::warn!("{prov} search {t:?}: {e:#}"); errors += 1; }
                }
                if best.as_ref().is_some_and(|b| b.score > 0.975) { break 'search; }
            }
        }
        if let Some(b) = best.as_ref().filter(|b| b.score >= SURE) {
            match p.details(&b.provider, &b.id).await { Ok(d) => { if note.is_empty() { note = format!("Matched by title on {}", pretty(&b.provider)); } found.push(d) } Err(e) => { tracing::warn!("{} {}: {e:#}", b.provider, b.id); errors += 1; } }
        }
    }
    // 4. Fill gaps from the other databases.
    if let Some(first) = found.first() {
        titles.insert(0, first.title.clone());
        let has = |x: &str| found.iter().any(|d| d.provider == x);
        let t = first.title.clone();
        let mut extra = vec![];
        for prov in p.enabled() {
            let wanted = !has(prov) && match prov { "steam" | "gog" => (pc || names::is_modern(&g.platform)) && prov == "steam", "wikipedia" => found.iter().all(|d| d.description.is_empty()), _ => true };
            if !wanted { continue; }
            if let Ok(v) = p.search(prov, &t, &g.platform).await {
                if let Some(c) = v.into_iter().filter(|c| c.score >= 0.96).max_by(|a, b| a.score.total_cmp(&b.score)) { if let Ok(d) = p.details(prov, &c.id).await { extra.push(d); } }
            }
        }
        found.extend(extra);
    }
    if let Some((system, _)) = names::platform_info(&g.platform).filter(|s| !s.0.is_empty()) {
        let mut n = vec![g.ev.rom_name.clone()];
        n.extend(titles.iter().cloned());
        n.retain(|x| !x.is_empty());
        match p.libretro(system, &n).await {
            // Real box scans come first for console games.
            Ok(Some(d)) => { if note.is_empty() { note = "Box art matched by file name".into(); } found.insert(if found.is_empty() { 0 } else { 1 }, d); }
            Ok(None) => {}
            Err(e) => { tracing::warn!("libretro {system}: {e:#}"); errors += 1; }
        }
    }
    let steam_id = found.iter().find(|d| d.provider == "steam").map(|d| d.id.clone());
    let sgdb = match found.first() { Some(d) => p.sgdb_art(steam_id.as_deref(), &d.title).await.unwrap_or_default(), None => vec![] };

    if found.is_empty() {
        let (state, note) = match best.filter(|b| b.score > 0.5) {
            Some(b) => ("review", format!("Closest match is \"{}\" on {}", b.title, pretty(&b.provider))),
            None if errors > 0 => ("error", "The game databases couldn't be reached. It will be tried again.".into()),
            None => ("unmatched", "No database knows this title. Use Identify to search by another name.".into()),
        };
        app.db.get().execute("UPDATE games SET meta_state=?, meta_note=? WHERE id=? AND meta_state<>'matched'", params![state, note, id])?;
        return Ok(());
    }

    // 5. Fetch artwork: first address that works, per kind.
    let pick = |f: fn(&Details) -> &Vec<String>, kind: &str| -> Vec<String> {
        let mut v: Vec<String> = found.iter().flat_map(|d| f(d).clone()).collect();
        v.extend(sgdb.iter().filter(|a| a.kind == kind).take(3).map(|a| a.url.clone()));
        v
    };
    let kinds: [(&str, Vec<String>); 4] = [("cover", pick(|d| &d.cover, "cover")), ("hero", pick(|d| &d.hero, "hero")), ("logo", pick(|d| &d.logo, "logo")), ("header", pick(|d| &d.header, "header"))];
    let fetched = futures::future::join_all(kinds.iter().filter(|k| !g.locked.contains(k.0)).map(|(k, urls)| { let p = &p; async move {
        for u in urls { if let Ok(b) = p.image(u).await { if let Ok(h) = art::store(app, b).await { return (*k, Some(h)); } } }
        (*k, None)
    } })).await;
    let mut shots = vec![];
    if !g.locked.contains("screenshots") {
        let src: Vec<String> = found.iter().find(|d| d.shots.len() > 2).or(found.iter().find(|d| !d.shots.is_empty())).map(|d| d.shots.iter().take(12).cloned().collect()).unwrap_or_default();
        for part in src.chunks(4) {
            for r in futures::future::join_all(part.iter().map(|u| { let p = &p; async move { art::store(app, p.image(u).await?).await.map_err(|e| anyhow::anyhow!(e.message)) } })).await {
                if let Ok(h) = r { if !shots.contains(&h) { shots.push(h); } }
            }
        }
    }

    let trailers = if g.locked.contains("trailers") { None } else {
        let src = found.iter().find(|d| d.provider == "steam" && !d.trailers.is_empty()).or(found.iter().find(|d| !d.trailers.is_empty())).map(|d| d.trailers.clone()).unwrap_or_default();
        Some(trailer_art(app, src).await)
    };

    // 6. Save, leaving alone everything a person has edited.
    let first = |f: fn(&Details) -> &String| found.iter().map(f).find(|s| !s.is_empty()).cloned();
    let lists = |f: fn(&Details) -> &Vec<String>, max: usize| { let mut seen = HashSet::new(); found.iter().find(|d| !f(d).is_empty()).map(|d| f(d).iter().filter(|t| seen.insert(t.to_lowercase())).take(max).cloned().collect::<Vec<_>>()) };
    let main = found.iter().find(|d| d.provider != "libretro");
    let mut db = app.db.get();
    let tx = db.transaction()?;
    // Someone may have edited the listing while this ran.
    let Some(locked) = tx.query_row("SELECT locked FROM games WHERE id=?", [id], |r| r.get::<_, String>(0)).optional()? else { return Ok(()) };
    let locked: HashSet<String> = serde_json::from_str(&locked).unwrap_or_default();
    let set = |col: &str, v: Option<String>| -> Res<()> { if let Some(v) = v.filter(|_| !locked.contains(col)) { tx.execute(&format!("UPDATE games SET {col}=? WHERE id=?"), params![v, id])?; } Ok(()) };
    let title = main.map(|d| d.title.clone()).or_else(|| first(|d| &d.title));
    if let Some(t) = title.filter(|t| !t.is_empty() && !locked.contains("title")) {
        let t = t.replace(['™', '®', '©'], "").trim().to_string();
        tx.execute("UPDATE games SET title=?, sort_title=? WHERE id=?", params![t, names::sort_title(&t), id])?;
    }
    set("short_description", first(|d| &d.short))?;
    set("description", first(|d| &d.description))?;
    set("developer", first(|d| &d.developer))?;
    set("publisher", first(|d| &d.publisher))?;
    set("release_date", first(|d| &d.release_date))?;
    set("website", first(|d| &d.website))?;
    set("requirements", first(|d| &d.requirements).filter(|_| pc))?;
    for (k, h) in fetched { set(k, h)?; }
    let links: Vec<_> = found.iter().flat_map(|d| d.links.clone()).collect();
    tx.execute("UPDATE games SET rating=COALESCE(?,rating), links=? WHERE id=?", params![found.iter().find_map(|d| d.rating), serde_json::to_string(&links)?, id])?;
    for (key, kind, v) in [("genres", "genre", lists(|d| &d.genres, 6)), ("tags", "tag", lists(|d| &d.tags, 20)), ("features", "feature", lists(|d| &d.features, 12))] {
        if let Some(v) = v.filter(|_| !locked.contains(key)) { games::set_terms(&tx, id, kind, &v)?; }
    }
    if !shots.is_empty() && !locked.contains("screenshots") { games::set_shots(&tx, id, &shots)?; }
    if let Some(t) = trailers.filter(|t| !t.is_empty() && !locked.contains("trailers")) { games::set_trailers(&tx, id, &t)?; }
    tx.execute("UPDATE games SET trailers_at=? WHERE id=?", params![now(), id])?;
    let state = if main.is_some() { "matched" } else { "review" };
    tx.execute("UPDATE games SET meta_state=?, meta_note=?, provider=COALESCE(?,provider), provider_id=COALESCE(?,provider_id), updated_at=? WHERE id=?",
        params![state, if state == "review" && errors == 0 && g.state != "error" { "Found box art but no description. Add an IGDB key for full ROM details.".to_string() } else { note }, main.map(|d| &d.provider), main.map(|d| &d.id), now(), id])?;
    games::reindex(&tx, id)?;
    tx.commit()?;
    Ok(())
}

/// Keeps each trailer's picture on the server, since pages may only show images from it.
async fn trailer_art(app: &App, list: Vec<Trailer>) -> Vec<Trailer> {
    let p = app.providers();
    futures::future::join_all(list.into_iter().map(|mut t| { let p = &p; async move {
        t.thumb = match p.image(&t.thumb).await { Ok(b) => art::store(app, b).await.unwrap_or_default(), Err(_) => String::new() };
        t
    } })).await
}

/// Looks up trailers for listings matched before trailers existed, slowly, so the stores aren't hammered.
pub async fn backfill_trailers(app: App) {
    let steam_link = regex::Regex::new(r"store\.steampowered\.com/app/(\d+)").unwrap();
    loop {
        let todo: Vec<(i64, Option<String>, Option<String>, String, String)> = {
            let db = app.db.get();
            let Ok(mut q) = db.prepare("SELECT id,provider,provider_id,links,locked FROM games WHERE trailers_at IS NULL AND meta_state IN('matched','review') ORDER BY id LIMIT 50") else { return };
            let v = q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))).map(|r| r.flatten().collect()).unwrap_or_default();
            v
        };
        if todo.is_empty() { return; }
        for (id, prov, pid, links, locked) in todo {
            let steam = if prov.as_deref() == Some("steam") { pid.clone() } else { steam_link.captures(&links).map(|c| c[1].to_string()) };
            let ask = match (&steam, prov.as_deref(), &pid) { (Some(s), _, _) => Some(("steam", s.clone())), (None, Some("igdb"), Some(i)) => Some(("igdb", i.clone())), _ => None };
            let mut list = vec![];
            if let Some((p, i)) = ask.filter(|_| !locked.contains("\"trailers\"")) {
                match app.providers().trailers(p, &i).await { Ok(v) => list = trailer_art(&app, v).await, Err(e) => tracing::debug!("trailers for game {id}: {e:#}") }
                tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
            }
            let mut db = app.db.get();
            let Ok(tx) = db.transaction() else { continue };
            let still: bool = tx.query_row("SELECT trailers_at IS NULL AND locked NOT LIKE '%\"trailers\"%' FROM games WHERE id=?", [id], |r| r.get(0)).unwrap_or(false);
            if still && !list.is_empty() { let _ = games::set_trailers(&tx, id, &list); }
            let _ = tx.execute("UPDATE games SET trailers_at=? WHERE id=?", params![now(), id]);
            let _ = tx.commit();
        }
    }
}

pub fn pretty(p: &str) -> &str { match p { "steam" => "Steam", "gog" => "GOG", "igdb" => "IGDB", "rawg" => "RAWG", "wikipedia" => "Wikipedia", x => x } }

/// Every piece of alternative art the databases offer for a game.
pub async fn art_options(app: &App, id: i64) -> Res<Vec<ArtOption>> {
    let Some(g) = load(app, id)? else { return Err(crate::error::AppError::not_found("That game")) };
    let p = app.providers();
    let mut found: Vec<Details> = vec![];
    if let (Some(a), Some(b)) = (&g.provider, &g.provider_id) { if let Ok(d) = p.details(a, b).await { found.push(d); } }
    for prov in p.enabled().into_iter().filter(|x| *x != "wikipedia" && (names::is_pc(&g.platform) || (*x == "steam" && names::is_modern(&g.platform)) || !["steam", "gog"].contains(x))) {
        if found.iter().any(|d| d.provider == prov) { continue; }
        if let Ok(v) = p.search(prov, &g.title, &g.platform).await {
            if let Some(c) = v.into_iter().filter(|c| c.score >= SURE).max_by(|a, b| a.score.total_cmp(&b.score)) { if let Ok(d) = p.details(prov, &c.id).await { found.push(d); } }
        }
    }
    if let Some((system, _)) = names::platform_info(&g.platform).filter(|s| !s.0.is_empty()) { if let Ok(Some(d)) = p.libretro(system, &[g.ev.rom_name.clone(), g.title.clone()]).await { found.push(d); } }
    let mut out = vec![];
    let mut seen = HashSet::new();
    for d in &found {
        let source = match d.provider.as_str() { "steam" => "Steam", "gog" => "GOG", "igdb" => "IGDB", "rawg" => "RAWG", _ => "libretro" };
        for (kind, v) in [("cover", &d.cover), ("hero", &d.hero), ("logo", &d.logo), ("header", &d.header)] { for u in v { if seen.insert((kind, u.clone())) { out.push(ArtOption { kind, url: u.clone(), thumb: u.clone(), source }); } } }
        for u in d.shots.iter().take(12) { if seen.insert(("hero", u.clone())) { out.push(ArtOption { kind: "hero", url: u.clone(), thumb: u.clone(), source }); } }
    }
    let steam = found.iter().find(|d| d.provider == "steam").map(|d| d.id.clone());
    out.extend(p.sgdb_art(steam.as_deref(), &g.title).await.unwrap_or_default());
    out.retain(|a| url::Url::parse(&a.url).is_ok_and(|u| providers::art_host_ok(&u)));
    Ok(out)
}

#[cfg(test)]
mod live {
    //! Talks to the real databases. Run with `cargo test live -- --ignored --nocapture`.
    use super::*;
    fn p() -> providers::Providers { let _ = rustls::crypto::ring::default_provider().install_default(); providers::Providers::new(providers::http_client()) }

    #[tokio::test]
    #[ignore]
    async fn steam() {
        let p = p();
        let c = p.search("steam", "Portal 2", "").await.unwrap();
        let b = c.iter().max_by(|a, b| a.score.total_cmp(&b.score)).unwrap();
        assert_eq!(b.id, "620");
        let d = p.details("steam", "620").await.unwrap();
        println!("{d:#?}");
        assert_eq!(d.release_date, "2011-04-18");
        assert!(d.tags.len() > 5 && d.genres.len() > 0 && d.shots.len() > 3 && d.description.len() > 100 && !d.requirements.is_empty());
        for (k, v) in [("cover", &d.cover), ("hero", &d.hero), ("logo", &d.logo), ("header", &d.header)] {
            let mut ok = false;
            for u in v { let r = p.image(u).await; println!("{k} {u} {:?}", r.as_ref().map(|b| b.len())); ok |= r.is_ok(); }
            assert!(ok, "no working {k}");
        }
        // A newer game, whose art sits under hashed names.
        let d = p.details("steam", "1145350").await.unwrap();
        assert!(p.image(&d.cover[0]).await.is_ok() && p.image(&d.hero[0]).await.is_ok(), "{:?}", d.cover);
        // Trailers: a picture, and a playlist whose parts are reachable the way the proxy fetches them.
        println!("{:#?}", d.trailers);
        let t = d.trailers.first().expect("Steam listed no trailers");
        assert!(p.image(&t.thumb).await.is_ok(), "{}", t.thumb);
        let m = p.steam_video(&t.src, None).await.unwrap().text().await.unwrap();
        assert!(m.starts_with("#EXTM3U"), "{m}");
        let child = m.lines().find(|l| !l.starts_with('#') && !l.trim().is_empty()).expect("no variant").trim().replace(providers::STEAM_VIDEO, "");
        let child = if child.starts_with("http") { child } else { format!("{}/{child}", t.src.rsplit_once('/').unwrap().0) };
        let r = p.steam_video(&child.split('?').next().unwrap(), None).await.unwrap();
        assert!(r.status().is_success(), "{child}: {}", r.status());
        println!("{child}: {}", r.text().await.unwrap().lines().take(8).collect::<Vec<_>>().join(" | "));
        assert_eq!(p.trailers("steam", "1145350").await.unwrap(), d.trailers);
    }

    #[tokio::test]
    #[ignore]
    async fn roms() {
        let p = p();
        let c = p.search("wikipedia", "Super Mario World", "").await.unwrap();
        println!("{c:#?}");
        let d = p.details("wikipedia", &c[0].id).await.unwrap();
        assert!(d.description.len() > 200 && d.title == "Super Mario World");
        println!("hasheous: {:?}", p.hasheous("cdd3c8c37322978ca8669b34bc89c804", "6b47bb75d16514b6a476aa0c73a683a2a4c18765").await);
        let snes = "Nintendo - Super Nintendo Entertainment System";
        for name in ["Super Mario World (USA)", "super mario world"] {
            let d = p.libretro(snes, &[name.into()]).await.unwrap().unwrap();
            println!("{d:#?}");
            let r = providers::http_client().get(&d.cover[0]).send().await.unwrap();
            println!("final address {} {} {:?}", r.url(), r.status(), r.headers());
            println!("{:?}", p.image(&d.cover[0]).await.map(|b| b.len()));
            assert!(p.image(&d.cover[0]).await.is_ok());
        }
    }
}
