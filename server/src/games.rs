use crate::{
    art,
    auth::{Role, User},
    db::now,
    downloads::versions_json,
    error::{AppError, Res, J},
    meta::{self, names, providers::{steam_video_path, youtube_id, Trailer}},
    recommend,
    App,
};
use axum::{
    body::Bytes,
    extract::{Path, Query, State},
    Json,
};
use rusqlite::{params, params_from_iter, types::Value as Sql, Connection, OptionalExtension, Transaction};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{BTreeSet, HashMap};

const COLS: &str = "g.id,g.title,g.platform,g.short_description,g.release_date,g.developer,g.publisher,g.cover,g.hero,g.logo,g.header,g.status,g.meta_state,g.rating,g.created_at,
 (SELECT COALESCE(SUM(size),0) FROM versions WHERE game_id=g.id),(SELECT COUNT(*) FROM downloads WHERE game_id=g.id),(SELECT group_concat(hash) FROM (SELECT hash FROM game_shots WHERE game_id=g.id ORDER BY pos LIMIT 4))";

pub fn art_url(h: Option<String>) -> Value { h.map_or(Value::Null, |h| json!(format!("/api/v1/art/{h}"))) }

fn row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    Ok(json!({"id": r.get::<_, i64>(0)?, "title": r.get::<_, String>(1)?, "platform": r.get::<_, String>(2)?, "short_description": r.get::<_, String>(3)?, "release_date": r.get::<_, String>(4)?,
        "developer": r.get::<_, String>(5)?, "publisher": r.get::<_, String>(6)?, "art": {"cover": art_url(r.get(7)?), "hero": art_url(r.get(8)?), "logo": art_url(r.get(9)?), "header": art_url(r.get(10)?)},
        "status": r.get::<_, String>(11)?, "meta_state": r.get::<_, String>(12)?, "rating": r.get::<_, Option<i64>>(13)?, "created_at": r.get::<_, i64>(14)?, "size": r.get::<_, i64>(15)?, "downloads": r.get::<_, i64>(16)?,
        "screenshots": r.get::<_, Option<String>>(17)?.unwrap_or_default().split(',').filter(|s| !s.is_empty()).map(|h| format!("/api/v1/art/{h}")).collect::<Vec<_>>()}))
}

fn add_terms(db: &Connection, games: &mut [Value]) -> Res<()> {
    let mut q = db.prepare_cached("SELECT kind,name FROM game_terms WHERE game_id=? AND kind IN('genre','tag') ORDER BY kind,pos")?;
    for g in games {
        let (mut ge, mut ta) = (vec![], vec![]);
        for t in q.query_map([g["id"].as_i64()], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))? { let (k, n) = t?; if k == "genre" { ge.push(n) } else { ta.push(n) } }
        ta.truncate(8);
        g["genres"] = json!(ge);
        g["tags"] = json!(ta);
    }
    Ok(())
}

/// These games, in this order. Missing or hidden ones are skipped.
pub fn fetch_ids(db: &Connection, ids: &[i64]) -> Res<Vec<Value>> {
    if ids.is_empty() { return Ok(vec![]); }
    let list = ids.iter().map(|i| i.to_string()).collect::<Vec<_>>().join(",");
    let mut v = fetch(db, &format!("WHERE g.status='active' AND g.id IN ({list})"), [])?;
    let pos: HashMap<i64, usize> = ids.iter().enumerate().map(|(i, x)| (*x, i)).collect();
    v.sort_by_key(|g| pos.get(&g["id"].as_i64().unwrap_or(0)).copied().unwrap_or(usize::MAX));
    Ok(v)
}

pub fn fetch(db: &Connection, tail: &str, args: impl IntoIterator<Item = Sql>) -> Res<Vec<Value>> {
    let mut v = db.prepare(&format!("SELECT {COLS} FROM games g {tail}"))?.query_map(params_from_iter(args), row)?.collect::<Result<Vec<_>, _>>()?;
    add_terms(db, &mut v)?;
    Ok(v)
}

pub fn set_terms(tx: &Transaction, id: i64, kind: &str, v: &[String]) -> Res<()> {
    tx.execute("DELETE FROM game_terms WHERE game_id=? AND kind=?", params![id, kind])?;
    for (i, t) in v.iter().map(|t| t.trim()).filter(|t| !t.is_empty()).enumerate() {
        tx.execute("INSERT OR IGNORE INTO game_terms VALUES(?,?,?,?)", params![id, kind, t, i as i64])?;
    }
    Ok(())
}

pub fn set_trailers(tx: &Transaction, id: i64, v: &[Trailer]) -> Res<()> {
    tx.execute("DELETE FROM game_trailers WHERE game_id=?", [id])?;
    for (i, t) in v.iter().take(12).enumerate() {
        tx.execute("INSERT INTO game_trailers VALUES(?,?,?,?,?,?)", params![id, i as i64, t.source, t.src, t.title, Some(&t.thumb).filter(|h| !h.is_empty())])?;
    }
    Ok(())
}

fn trailers_raw(db: &Connection, id: i64) -> Res<Vec<Trailer>> {
    Ok(db.prepare_cached("SELECT source,src,title,thumb FROM game_trailers WHERE game_id=? ORDER BY pos")?
        .query_map([id], |r| Ok(Trailer { source: r.get(0)?, src: r.get(1)?, title: r.get(2)?, thumb: r.get::<_, Option<String>>(3)?.unwrap_or_default() }))?.collect::<Result<_, _>>()?)
}

/// Steam trailers play through this server; YouTube ones open on YouTube.
fn trailers_json(db: &Connection, id: i64) -> Res<Value> {
    Ok(json!(trailers_raw(db, id)?.into_iter().map(|t| json!({"source": t.source, "src": t.src, "title": t.title, "thumb": art_url(Some(t.thumb).filter(|h| !h.is_empty())),
        "play": if t.source == "steam" { format!("/api/v1/trailers/steam/{}", t.src) } else { format!("https://www.youtube.com/watch?v={}", t.src) }})).collect::<Vec<_>>()))
}

/// What this person has done with a game.
fn mine(db: &Connection, u: &User, id: i64) -> Res<Value> {
    let marks: Vec<String> = db.prepare_cached("SELECT kind FROM marks WHERE user_id=? AND game_id=?")?.query_map([u.id, id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let cols: Vec<i64> = db.prepare_cached("SELECT c.id FROM collections c JOIN collection_games cg ON cg.collection_id=c.id WHERE c.user_id=? AND cg.game_id=?")?.query_map([u.id, id], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let downloaded: bool = db.query_row("SELECT EXISTS(SELECT 1 FROM downloads WHERE user_id=? AND game_id=?)", [u.id, id], |r| r.get(0))?;
    Ok(json!({"favorite": marks.iter().any(|m| m == "favorite"), "played": marks.iter().any(|m| m == "played"), "ignored": marks.iter().any(|m| m == "ignored"), "downloaded": downloaded, "collections": cols}))
}

pub fn mine_json(db: &Connection, u: &User, id: i64) -> Res<Value> { mine(db, u, id) }

pub fn set_shots(tx: &Transaction, id: i64, v: &[String]) -> Res<()> {
    tx.execute("DELETE FROM game_shots WHERE game_id=?", [id])?;
    for (i, h) in v.iter().enumerate() { tx.execute("INSERT INTO game_shots VALUES(?,?,?)", params![id, i as i64, h])?; }
    Ok(())
}

pub fn reindex(tx: &Transaction, id: i64) -> Res<()> {
    tx.execute("DELETE FROM games_fts WHERE rowid=?", [id])?;
    tx.execute("INSERT INTO games_fts(rowid,title,people,terms,body) SELECT id,title,developer||' '||publisher,platform||' '||COALESCE((SELECT group_concat(name,' ') FROM game_terms WHERE game_id=g.id),''),short_description FROM games g WHERE id=?", [id])?;
    Ok(())
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ListQ { pub q: String, tags: String, genres: String, features: String, platform: String, from: String, to: String, sort: String, status: String, meta: String, page: Option<u32>, per_page: Option<u32> }

fn split(s: &str) -> impl Iterator<Item = &str> { s.split(',').map(str::trim).filter(|s| !s.is_empty()) }

fn fts(q: &str) -> String {
    let w: Vec<String> = q.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).take(12).map(|w| format!("\"{w}\"*")).collect();
    w.join(" ")
}

fn filter(db: &Connection, u: &User, q: &ListQ) -> Res<(String, Vec<Sql>, bool)> {
    let (mut w, mut a): (Vec<String>, Vec<Sql>) = (vec![], vec![]);
    let status = if u.role == Role::Admin && !q.status.is_empty() { q.status.as_str() } else { "active" };
    if status != "any" { w.push("g.status=?".into()); a.push(status.to_string().into()); }
    let m = fts(&q.q);
    let mut ranked = false;
    if !m.is_empty() {
        let n: i64 = db.query_row("SELECT COUNT(*) FROM games_fts WHERE games_fts MATCH ?", [&m], |r| r.get(0))?;
        if n > 0 {
            w.push("g.id IN (SELECT rowid FROM games_fts WHERE games_fts MATCH ?)".into());
            a.push(m.into());
            ranked = true;
        } else {
            // Nothing matched as typed, so allow for spelling slips.
            let all = db.prepare("SELECT id,title FROM games")?.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?.collect::<Result<Vec<_>, _>>()?;
            let want = q.q.to_lowercase();
            let near: Vec<String> = all.iter().filter(|(_, t)| {
                let t = t.to_lowercase();
                names::similarity(&want, &t) > 0.6 || (want.len() > 3 && t.split_whitespace().any(|x| strsim::normalized_damerau_levenshtein(&want, x) >= 0.7))
            }).map(|x| x.0.to_string()).collect();
            w.push(format!("g.id IN ({})", near.join(",")));
        }
    }
    for (kind, list) in [("tag", &q.tags), ("genre", &q.genres), ("feature", &q.features)] {
        for t in split(list) { w.push(format!("EXISTS(SELECT 1 FROM game_terms t WHERE t.game_id=g.id AND t.kind='{kind}' AND t.name=?)")); a.push(t.to_string().into()); }
    }
    let p: Vec<&str> = split(&q.platform).collect();
    if !p.is_empty() { w.push(format!("g.platform IN ({})", vec!["?"; p.len()].join(","))); a.extend(p.iter().map(|x| Sql::from(x.to_string()))); }
    if !q.from.is_empty() { w.push("g.release_date>=?".into()); a.push(q.from.clone().into()); }
    if !q.to.is_empty() { w.push("g.release_date<>'' AND substr(g.release_date,1,length(?))<=?".into()); a.push(q.to.clone().into()); a.push(q.to.clone().into()); }
    if !q.meta.is_empty() { let m: Vec<&str> = split(&q.meta).collect(); w.push(format!("g.meta_state IN ({})", vec!["?"; m.len()].join(","))); a.extend(m.iter().map(|x| Sql::from(x.to_string()))); }
    Ok((if w.is_empty() { "1".into() } else { w.join(" AND ") }, a, ranked))
}

pub async fn list(State(app): State<App>, u: User, Query(q): Query<ListQ>) -> Res<Json<Value>> {
    let db = app.db.get();
    let (w, a, ranked) = filter(&db, &u, &q)?;
    let total: i64 = db.query_row(&format!("SELECT COUNT(*) FROM games g WHERE {w}"), params_from_iter(a.clone()), |r| r.get(0))?;
    let per = q.per_page.unwrap_or(30).clamp(1, 100);
    let page = q.page.unwrap_or(1).max(1);
    let mut args = a.clone();
    let order = match q.sort.as_str() {
        "title" => "g.sort_title".to_string(),
        "release" => "g.release_date DESC,g.sort_title".into(),
        "popular" => "(SELECT COUNT(*) FROM downloads WHERE game_id=g.id) DESC,g.created_at DESC".into(),
        "rating" => "g.rating IS NULL,g.rating DESC,g.sort_title".into(),
        "size" => "(SELECT SUM(size) FROM versions WHERE game_id=g.id) DESC".into(),
        "added" => "g.created_at DESC,g.id DESC".into(),
        _ if ranked => {
            args.push(fts(&q.q).into());
            // A title that begins with the search beats any other hit.
            args.push(format!("{}%", q.q.trim().to_lowercase().replace('%', "")).into());
            "(lower(g.title) LIKE ?) DESC,f.s".into()
        }
        _ => "g.created_at DESC,g.id DESC".into(),
    };
    let rows = if order.ends_with("f.s") {
        let like = args.pop().unwrap();
        let m = args.pop().unwrap();
        let mut b = vec![m];
        b.extend(args);
        b.push(like);
        fetch(&db, &format!("JOIN (SELECT rowid id,bm25(games_fts,10,3,2,1) s FROM games_fts WHERE games_fts MATCH ?) f ON f.id=g.id WHERE {w} ORDER BY {order} LIMIT {per} OFFSET {}", (page - 1) as u64 * per as u64), b)?
    } else {
        fetch(&db, &format!("WHERE {w} ORDER BY {order} LIMIT {per} OFFSET {}", (page - 1) as u64 * per as u64), args)?
    };
    // Counts for the filter column, for the games that match right now.
    let facet = |kind: &str, n: u32| -> Res<Vec<Value>> {
        let mut v: Vec<Sql> = vec![kind.to_string().into()];
        v.extend(a.clone());
        Ok(db.prepare(&format!("SELECT t.name,COUNT(*) c FROM game_terms t JOIN games g ON g.id=t.game_id WHERE t.kind=? AND {w} GROUP BY t.name ORDER BY c DESC,t.name LIMIT {n}"))?
            .query_map(params_from_iter(v), |r| Ok(json!({"name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?})))?.collect::<Result<_, _>>()?)
    };
    let plats = db.prepare(&format!("SELECT g.platform,COUNT(*) c FROM games g WHERE {w} GROUP BY g.platform ORDER BY c DESC"))?
        .query_map(params_from_iter(a.clone()), |r| Ok(json!({"name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"total": total, "page": page, "per_page": per, "games": rows, "facets": {"tags": facet("tag", 60)?, "genres": facet("genre", 30)?, "features": facet("feature", 20)?, "platforms": plats}})))
}

pub async fn suggest(State(app): State<App>, u: User, Query(q): Query<ListQ>) -> Res<Json<Value>> {
    let q = ListQ { q: q.q, per_page: Some(6), ..Default::default() };
    if q.q.trim().is_empty() { return Ok(Json(json!({"games": [], "tags": []}))); }
    let tags = {
        let db = app.db.get();
        let like = format!("{}%", q.q.trim().replace('%', ""));
        let v = db.prepare("SELECT t.name,COUNT(*) c FROM game_terms t JOIN games g ON g.id=t.game_id AND g.status='active' WHERE t.kind='tag' AND t.name LIKE ? GROUP BY t.name ORDER BY c DESC LIMIT 4")?
            .query_map([like], |r| Ok(json!({"name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?})))?.collect::<Result<Vec<_>, _>>()?;
        v
    };
    let Json(mut l) = list(State(app), u, Query(q)).await?;
    Ok(Json(json!({"games": l["games"].take(), "tags": tags})))
}

/// Everything the front page needs in one request.
pub async fn home(State(app): State<App>, u: User) -> Res<Json<Value>> {
    let db = app.db.get();
    let day = now() / 86400;
    // The featured set changes daily and prefers well-illustrated, well-rated games.
    let featured = fetch(&db, "WHERE g.status='active' AND (g.hero IS NOT NULL OR g.header IS NOT NULL OR EXISTS(SELECT 1 FROM game_shots WHERE game_id=g.id)) ORDER BY ((g.id*7919+?)*104729)%1000 + COALESCE(g.rating,60)*6 DESC LIMIT 12", [Sql::from(day)])?;
    let recent = fetch(&db, "WHERE g.status='active' ORDER BY g.created_at DESC,g.id DESC LIMIT 12", [])?;
    let popular = fetch(&db, "WHERE g.status='active' AND EXISTS(SELECT 1 FROM downloads WHERE game_id=g.id) ORDER BY (SELECT COUNT(*) FROM downloads WHERE game_id=g.id) DESC,g.id LIMIT 12", [])?;
    let top = fetch(&db, "WHERE g.status='active' AND g.rating IS NOT NULL ORDER BY g.rating DESC,g.id LIMIT 12", [])?;
    let model = recommend::Model::build(&db)?;
    let (picks, liked) = recommend::recommend(&db, &model, u.id, 12, &Default::default())?;
    let foryou = recommend::games_for(&db, &picks)?;
    let shelves = crate::library::shelves_json(&db, &u, 12)?;
    let terms = |kind: &str, n: i64| -> Res<Vec<Value>> {
        Ok(db.prepare("SELECT t.name,COUNT(*) c,(SELECT COALESCE(g2.hero,g2.header,(SELECT hash FROM game_shots WHERE game_id=g2.id LIMIT 1)) FROM game_terms t2 JOIN games g2 ON g2.id=t2.game_id WHERE t2.kind=t.kind AND t2.name=t.name AND g2.status='active' ORDER BY COALESCE(g2.rating,0) DESC LIMIT 1)
            FROM game_terms t JOIN games g ON g.id=t.game_id AND g.status='active' WHERE t.kind=? GROUP BY t.name ORDER BY c DESC,t.name LIMIT ?")?
            .query_map(params![kind, n], |r| Ok(json!({"name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?, "art": art_url(r.get(2)?)})))?.collect::<Result<_, _>>()?)
    };
    let platforms = db.prepare("SELECT platform,COUNT(*) c FROM games WHERE status='active' GROUP BY platform ORDER BY c DESC")?
        .query_map([], |r| Ok(json!({"name": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?})))?.collect::<Result<Vec<_>, _>>()?;
    let total: i64 = db.query_row("SELECT COUNT(*) FROM games WHERE status='active'", [], |r| r.get(0))?;
    Ok(Json(json!({"total": total, "featured": featured, "recent": recent, "popular": popular, "top_rated": top, "for_you": {"because": liked, "games": foryou}, "shelves": shelves, "genres": terms("genre", 16)?, "tags": terms("tag", 24)?, "platforms": platforms})))
}

/// A random game the person hasn't downloaded, for browsing one at a time.
pub async fn random(State(app): State<App>, u: User) -> Res<Json<Value>> {
    let v = fetch(&app.db.get(), "WHERE g.status='active' ORDER BY g.id IN (SELECT game_id FROM downloads WHERE user_id=?),RANDOM() LIMIT 1", [Sql::from(u.id)])?;
    v.into_iter().next().map(Json).ok_or_else(|| AppError::not_found("A game"))
}

pub fn visible(db: &Connection, u: &User, id: i64) -> Res<Option<i64>> {
    let r = db.query_row("SELECT status,uploader_id FROM games WHERE id=?", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<i64>>(1)?))).optional()?;
    match r { Some((s, up)) if s == "active" || u.role == Role::Admin => Ok(up), _ => Err(AppError::not_found("That game")) }
}

fn can_edit(app: &App, db: &Connection, u: &User, id: i64) -> Res<bool> {
    let up = visible(db, u, id)?;
    Ok(u.role == Role::Admin || up == Some(u.id) || app.settings.read().edit_policy == "everyone")
}

fn must_edit(app: &App, db: &Connection, u: &User, id: i64) -> Res<()> {
    if can_edit(app, db, u, id)? { Ok(()) } else { Err(AppError::forbidden("On this server only the uploader or an admin can edit a listing.")) }
}

fn full(app: &App, db: &Connection, u: &User, id: i64) -> Res<Value> {
    visible(db, u, id)?;
    let mut g = fetch(db, "WHERE g.id=?", [Sql::from(id)])?.pop().ok_or_else(|| AppError::not_found("That game"))?;
    db.query_row("SELECT sort_title,meta_note,provider,provider_id,description,website,requirements,links,locked,updated_at,(SELECT username FROM users WHERE id=uploader_id),uploader_id FROM games WHERE id=?", [id], |r| {
        g["sort_title"] = json!(r.get::<_, String>(0)?);
        g["meta_note"] = json!(r.get::<_, String>(1)?);
        g["provider"] = json!(r.get::<_, Option<String>>(2)?);
        g["provider_id"] = json!(r.get::<_, Option<String>>(3)?);
        g["description"] = json!(r.get::<_, String>(4)?);
        g["website"] = json!(r.get::<_, String>(5)?);
        g["requirements"] = json!(r.get::<_, String>(6)?);
        g["links"] = serde_json::from_str(&r.get::<_, String>(7)?).unwrap_or(json!([]));
        g["locked"] = serde_json::from_str(&r.get::<_, String>(8)?).unwrap_or(json!([]));
        g["updated_at"] = json!(r.get::<_, i64>(9)?);
        g["uploader"] = json!(r.get::<_, Option<String>>(10)?);
        Ok(())
    })?;
    let all = |k: &str| -> Res<Vec<String>> { Ok(db.prepare_cached("SELECT name FROM game_terms WHERE game_id=? AND kind=? ORDER BY pos")?.query_map(params![id, k], |r| r.get(0))?.collect::<Result<_, _>>()?) };
    g["genres"] = json!(all("genre")?);
    g["tags"] = json!(all("tag")?);
    g["features"] = json!(all("feature")?);
    g["screenshots"] = json!(db.prepare_cached("SELECT hash FROM game_shots WHERE game_id=? ORDER BY pos")?.query_map([id], |r| Ok(format!("/api/v1/art/{}", r.get::<_, String>(0)?)))?.collect::<Result<Vec<_>, _>>()?);
    g["versions"] = json!(versions_json(db, id)?);
    g["trailers"] = trailers_json(db, id)?;
    g["mine"] = mine(db, u, id)?;
    g["ra"] = crate::ra::summary(db, id);
    g["can_edit"] = json!(can_edit(app, db, u, id)?);
    if u.role >= Role::Mod { g["open_flags"] = json!(db.query_row("SELECT COUNT(*) FROM flags WHERE game_id=? AND status='open'", [id], |r| r.get::<_, i64>(0))?); }
    Ok(g)
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct GetQ { peek: bool }

pub async fn get(State(app): State<App>, u: User, Path(id): Path<i64>, Query(q): Query<GetQ>) -> Res<Json<Value>> {
    let db = app.db.get();
    let g = full(&app, &db, &u, id)?;
    if q.peek { return Ok(Json(g)); }
    // Opening a page more than once is a small sign of interest, for recommendations.
    db.execute("INSERT INTO views VALUES(?,?,1,?) ON CONFLICT(user_id,game_id) DO UPDATE SET n=n+(at<excluded.at-1800),at=excluded.at", params![u.id, id, now()])?;
    Ok(Json(g))
}

// ---- Editing. Every change keeps the previous state, so anything can be undone. ----

const TEXT: &[(&str, usize)] = &[("title", 200), ("short_description", 1000), ("description", 60000), ("developer", 300), ("publisher", 300), ("release_date", 10), ("website", 500), ("requirements", 10000), ("platform", 60)];
const LISTS: &[(&str, &str)] = &[("genres", "genre"), ("tags", "tag"), ("features", "feature")];
const ART: &[&str] = &["cover", "hero", "logo", "header"];

fn snapshot(db: &Connection, id: i64) -> Res<Value> {
    let mut s = db.query_row("SELECT title,short_description,description,developer,publisher,release_date,website,requirements,platform,cover,hero,logo,header,locked,provider,provider_id FROM games WHERE id=?", [id], |r| {
        let mut m = serde_json::Map::new();
        for (i, (k, _)) in TEXT.iter().enumerate() { m.insert(k.to_string(), json!(r.get::<_, String>(i)?)); }
        for (i, k) in ART.iter().enumerate() { m.insert(k.to_string(), json!(r.get::<_, Option<String>>(9 + i)?)); }
        m.insert("locked".into(), serde_json::from_str(&r.get::<_, String>(13)?).unwrap_or(json!([])));
        m.insert("provider".into(), json!(r.get::<_, Option<String>>(14)?));
        m.insert("provider_id".into(), json!(r.get::<_, Option<String>>(15)?));
        Ok(Value::Object(m))
    })?;
    for (k, kind) in LISTS { s[k] = json!(db.prepare_cached("SELECT name FROM game_terms WHERE game_id=? AND kind=? ORDER BY pos")?.query_map(params![id, kind], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?); }
    s["screenshots"] = json!(db.prepare_cached("SELECT hash FROM game_shots WHERE game_id=? ORDER BY pos")?.query_map([id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?);
    s["trailers"] = json!(trailers_raw(db, id)?);
    Ok(s)
}

fn remember(tx: &Transaction, u: &User, id: i64, summary: &str) -> Res<()> {
    let s = snapshot(tx, id)?;
    tx.execute("INSERT INTO revisions(game_id,user_id,at,summary,snapshot) VALUES(?,?,?,?,?)", params![id, u.id, now(), summary, s.to_string()])?;
    tx.execute("DELETE FROM revisions WHERE game_id=?1 AND id NOT IN (SELECT id FROM revisions WHERE game_id=?1 ORDER BY id DESC LIMIT 50)", [id])?;
    Ok(())
}

fn strings(v: &Value, k: &str) -> Res<Vec<String>> {
    let a = v.as_array().ok_or_else(|| AppError::bad(format!("{k} must be a list of text.")))?;
    if a.len() > 60 { return Err(AppError::bad(format!("{k} can have at most 60 entries."))); }
    a.iter().map(|x| x.as_str().map(|s| s.replace(',', " ").trim().chars().take(60).collect()).ok_or_else(|| AppError::bad(format!("{k} must be a list of text.")))).collect()
}

/// Applies the given fields. `lock` keeps later lookups from overwriting them.
fn apply(tx: &Transaction, id: i64, b: &serde_json::Map<String, Value>, lock: bool) -> Res<Vec<String>> {
    let mut changed = vec![];
    for (k, v) in b {
        if let Some((col, max)) = TEXT.iter().find(|x| x.0 == k) {
            let s = v.as_str().ok_or_else(|| AppError::bad(format!("{k} must be text.")))?.trim();
            if s.chars().count() > *max { return Err(AppError::bad(format!("{k} can be at most {max} characters."))); }
            if *col == "title" && s.is_empty() { return Err(AppError::bad("A listing needs a title.")); }
            if *col == "release_date" && !s.is_empty() && names::iso_date(s) != s { return Err(AppError::bad("Write the release date as YYYY, YYYY-MM or YYYY-MM-DD.")); }
            if *col == "website" && !s.is_empty() && !s.starts_with("https://") && !s.starts_with("http://") { return Err(AppError::bad("The website must start with http:// or https://.")); }
            tx.execute(&format!("UPDATE games SET {col}=? WHERE id=?"), params![s, id])?;
            if *col == "title" { tx.execute("UPDATE games SET sort_title=? WHERE id=?", params![names::sort_title(s), id])?; }
        } else if let Some((_, kind)) = LISTS.iter().find(|x| x.0 == k) {
            set_terms(tx, id, kind, &strings(v, k)?)?;
        } else if ART.contains(&k.as_str()) || k == "screenshots" {
            let ok = |h: &str| -> Res<String> {
                let h = h.rsplit('/').next().unwrap_or("");
                tx.query_row("SELECT hash FROM art WHERE hash=?", [h], |r| r.get(0)).optional()?.ok_or_else(|| AppError::bad(format!("{k}: no such image on this server.")))
            };
            if k == "screenshots" {
                let list = v.as_array().filter(|a| a.len() <= 60).ok_or_else(|| AppError::bad("screenshots must be a list of at most 60 images."))?;
                let mut v = list.iter().map(|h| ok(h.as_str().unwrap_or(""))).collect::<Res<Vec<_>>>()?;
                let mut seen = BTreeSet::new();
                v.retain(|h| seen.insert(h.clone()));
                set_shots(tx, id, &v)?;
            } else {
                let h = match v { Value::Null => None, Value::String(s) => Some(ok(s)?), _ => return Err(AppError::bad(format!("{k} must be an image address or null."))) };
                tx.execute(&format!("UPDATE games SET {k}=? WHERE id=?"), params![h, id])?;
            }
        } else if k == "trailers" {
            let list = v.as_array().filter(|a| a.len() <= 12).ok_or_else(|| AppError::bad("trailers must be a list of at most 12."))?;
            let mut out = vec![];
            for t in list {
                let src = t["src"].as_str().unwrap_or("");
                let (source, src) = match t["source"].as_str().unwrap_or("youtube") {
                    "steam" => ("steam", steam_video_path(src).ok_or_else(|| AppError::bad("That isn't a Steam trailer address."))?),
                    "youtube" => ("youtube", youtube_id(src).ok_or_else(|| AppError::bad("That isn't a YouTube video link."))?),
                    _ => return Err(AppError::bad("A trailer's source must be steam or youtube.")),
                };
                let thumb = t["thumb"].as_str().map(|h| h.rsplit('/').next().unwrap_or("").to_string()).filter(|h| tx.query_row("SELECT 1 FROM art WHERE hash=?", [h], |_| Ok(())).optional().ok().flatten().is_some()).unwrap_or_default();
                let title: String = t["title"].as_str().unwrap_or("").trim().chars().take(200).collect();
                out.push(Trailer { source: source.into(), src, title, thumb });
            }
            set_trailers(tx, id, &out)?;
        } else if k == "locked" {
            tx.execute("UPDATE games SET locked=? WHERE id=?", params![serde_json::to_string(&strings(v, k)?)?, id])?;
            continue;
        } else {
            return Err(AppError::bad(format!("{k} is not a field that can be edited.")));
        }
        changed.push(k.clone());
    }
    if lock && !changed.is_empty() && !b.contains_key("locked") {
        let l: String = tx.query_row("SELECT locked FROM games WHERE id=?", [id], |r| r.get(0))?;
        let mut l: BTreeSet<String> = serde_json::from_str(&l).unwrap_or_default();
        l.extend(changed.iter().cloned());
        tx.execute("UPDATE games SET locked=? WHERE id=?", params![serde_json::to_string(&l)?, id])?;
    }
    tx.execute("UPDATE games SET updated_at=? WHERE id=?", params![now(), id])?;
    reindex(tx, id)?;
    Ok(changed)
}

pub async fn patch(State(app): State<App>, u: User, Path(id): Path<i64>, J(mut b): J<serde_json::Map<String, Value>>) -> Res<Json<Value>> {
    { let db = app.db.get(); must_edit(&app, &db, &u, id)?; }
    // A YouTube trailer added by hand gets its picture from YouTube first.
    if let Some(list) = b.get_mut("trailers").and_then(|v| v.as_array_mut()) {
        let p = app.providers();
        for t in list.iter_mut().filter(|t| t["source"] == "youtube" && t["thumb"].as_str().is_none_or(|s| s.is_empty())) {
            if let Some(yid) = t["src"].as_str().and_then(youtube_id) {
                if let Ok(img) = p.image(&format!("https://i.ytimg.com/vi/{yid}/hqdefault.jpg")).await { if let Ok(h) = art::store(&app, img).await { t["thumb"] = json!(h); } }
            }
        }
    }
    let mut db = app.db.get();
    let tx = db.transaction()?;
    let keys: Vec<&str> = b.keys().map(|k| k.as_str()).collect();
    remember(&tx, &u, id, &format!("Edited {}", keys.join(", ").replace('_', " ")))?;
    let changed = apply(&tx, id, &b, true)?;
    if !changed.is_empty() {
        // A person has filled this listing in, so it no longer needs attention.
        tx.execute("UPDATE games SET meta_state='matched',meta_note='Edited by hand' WHERE id=? AND meta_state IN('unmatched','review','error')", [id])?;
    }
    tx.commit()?;
    Ok(Json(full(&app, &db, &u, id)?))
}

/// Games for a shelf that fills itself from a search. Its rule holds the same fields as /games takes.
pub fn rule_games(db: &Connection, u: &User, rule: &Value, limit: u32) -> Res<Vec<Value>> {
    let mut q: ListQ = serde_json::from_value(rule.clone()).unwrap_or_default();
    q.status.clear();
    let (w, a, _) = filter(db, u, &q)?;
    let order = match q.sort.as_str() {
        "title" => "g.sort_title", "release" => "g.release_date DESC,g.sort_title", "popular" => "(SELECT COUNT(*) FROM downloads WHERE game_id=g.id) DESC,g.created_at DESC",
        "rating" => "g.rating IS NULL,g.rating DESC,g.sort_title", "random" => "((g.id*7919+(unixepoch()/86400))*104729)%1000", _ => "g.created_at DESC,g.id DESC",
    };
    fetch(db, &format!("WHERE {w} ORDER BY {order} LIMIT {limit}"), a)
}

pub async fn history(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = app.db.get();
    visible(&db, &u, id)?;
    let v = db.prepare("SELECT r.id,r.at,r.summary,(SELECT username FROM users WHERE id=r.user_id) FROM revisions r WHERE game_id=? ORDER BY r.id DESC")?
        .query_map([id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "at": r.get::<_, i64>(1)?, "summary": r.get::<_, String>(2)?, "by": r.get::<_, Option<String>>(3)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(Value::Array(v)))
}

pub async fn revert(State(app): State<App>, u: User, Path((id, rev)): Path<(i64, i64)>) -> Res<Json<Value>> {
    let mut db = app.db.get();
    must_edit(&app, &db, &u, id)?;
    let s: String = db.query_row("SELECT snapshot FROM revisions WHERE id=? AND game_id=?", [rev, id], |r| r.get(0)).optional()?.ok_or_else(|| AppError::not_found("That change"))?;
    let mut m: serde_json::Map<String, Value> = serde_json::from_str(&s)?;
    let tx = db.transaction()?;
    remember(&tx, &u, id, "Restored an earlier version")?;
    let (p, pid) = (m.remove("provider"), m.remove("provider_id"));
    apply(&tx, id, &m, false)?;
    tx.execute("UPDATE games SET provider=?,provider_id=? WHERE id=?", params![p.and_then(|v| v.as_str().map(String::from)), pid.and_then(|v| v.as_str().map(String::from)), id])?;
    tx.commit()?;
    Ok(Json(full(&app, &db, &u, id)?))
}

#[derive(Deserialize)]
pub struct IdentifyQ { #[serde(default)] q: String }

pub async fn candidates(State(app): State<App>, u: User, Path(id): Path<i64>, Query(q): Query<IdentifyQ>) -> Res<Json<Value>> {
    let (title, platform) = {
        let db = app.db.get();
        must_edit(&app, &db, &u, id)?;
        db.query_row("SELECT title,platform FROM games WHERE id=?", [id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
    };
    let q = if q.q.trim().is_empty() { title } else { q.q };
    let p = app.providers();
    let on = p.enabled();
    let found = futures::future::join_all(on.iter().map(|x| p.search(x, &q, &platform))).await;
    let mut errors = HashMap::new();
    let mut all = vec![];
    for (name, r) in on.iter().zip(found) { match r { Ok(v) => all.extend(v), Err(e) => { errors.insert(*name, e.to_string()); } } }
    all.sort_by(|a, b| b.score.total_cmp(&a.score));
    all.truncate(40);
    Ok(Json(json!({"query": q, "candidates": all, "errors": errors})))
}

#[derive(Deserialize)]
pub struct Choose { provider: String, id: String, #[serde(default)] replace_edits: bool }

pub async fn identify(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<Choose>) -> Res<Json<Value>> {
    if !["steam", "gog", "igdb", "rawg", "wikipedia"].contains(&b.provider.as_str()) || b.id.parse::<u64>().is_err() { return Err(AppError::bad("Pick one of the suggested matches.")); }
    {
        let mut db = app.db.get();
        must_edit(&app, &db, &u, id)?;
        let tx = db.transaction()?;
        remember(&tx, &u, id, &format!("Matched to {} {}", meta::pretty(&b.provider), b.id))?;
        tx.execute("UPDATE games SET provider=?,provider_id=?,meta_state='pending',meta_note='' WHERE id=?", params![b.provider, b.id, id])?;
        if b.replace_edits { tx.execute("UPDATE games SET locked='[]' WHERE id=?", [id])?; }
        tx.commit()?;
    }
    app.queue_meta(id);
    Ok(Json(json!({"ok": true})))
}

pub async fn refresh(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    {
        let mut db = app.db.get();
        must_edit(&app, &db, &u, id)?;
        let tx = db.transaction()?;
        remember(&tx, &u, id, "Refreshed from the databases")?;
        tx.execute("UPDATE games SET meta_state='pending',meta_note='' WHERE id=?", [id])?;
        tx.commit()?;
    }
    app.queue_meta(id);
    Ok(Json(json!({"ok": true})))
}

pub async fn art_options(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    { let db = app.db.get(); must_edit(&app, &db, &u, id)?; }
    Ok(Json(json!(meta::art_options(&app, id).await?)))
}

#[derive(Deserialize)]
pub struct SetArt { kind: String, url: String }

fn put_art(app: &App, u: &User, id: i64, kind: &str, hash: String) -> Res<Json<Value>> {
    let mut db = app.db.get();
    let tx = db.transaction()?;
    remember(&tx, u, id, &format!("Changed the {}", if kind == "screenshots" { "screenshots" } else { kind }))?;
    let mut m = serde_json::Map::new();
    if kind == "screenshots" {
        let mut v: Vec<String> = serde_json::from_value(snapshot(&tx, id)?["screenshots"].clone())?;
        v.push(hash);
        m.insert(kind.into(), json!(v));
    } else {
        m.insert(kind.into(), json!(hash));
    }
    apply(&tx, id, &m, true)?;
    tx.commit()?;
    Ok(Json(full(app, &db, u, id)?))
}

fn art_kind(k: &str) -> Res<()> { if ART.contains(&k) || k == "screenshots" { Ok(()) } else { Err(AppError::bad("kind must be cover, hero, logo, header or screenshots.")) } }

pub async fn set_art(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<SetArt>) -> Res<Json<Value>> {
    art_kind(&b.kind)?;
    { let db = app.db.get(); must_edit(&app, &db, &u, id)?; }
    let img = app.providers().image(&b.url).await.map_err(|e| AppError::bad(format!("Couldn't load that image: {e}")))?;
    let h = art::store(&app, img).await?;
    put_art(&app, &u, id, &b.kind, h)
}

pub async fn upload_art(State(app): State<App>, u: User, Path((id, kind)): Path<(i64, String)>, body: Bytes) -> Res<Json<Value>> {
    art_kind(&kind)?;
    { let db = app.db.get(); must_edit(&app, &db, &u, id)?; }
    let h = art::store(&app, body.to_vec()).await?;
    put_art(&app, &u, id, &kind, h)
}

#[derive(Deserialize)]
pub struct Status { status: String }

pub async fn set_status(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<Status>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    if b.status != "active" && b.status != "hidden" { return Err(AppError::bad("status must be active or hidden.")); }
    if app.db.get().execute("UPDATE games SET status=? WHERE id=?", params![b.status, id])? == 0 { return Err(AppError::not_found("That game")); }
    app.db.audit(u.who(), if b.status == "hidden" { "hide_game" } else { "show_game" }, &format!("Game {id}"));
    Ok(Json(json!({"ok": true})))
}

pub fn remove(app: &App, u: &User, id: i64) -> Res<()> {
    let mut db = app.db.get();
    let title: String = db.query_row("SELECT title FROM games WHERE id=?", [id], |r| r.get(0)).optional()?.ok_or_else(|| AppError::not_found("That game"))?;
    let roots = db.prepare("SELECT root FROM versions WHERE game_id=?")?.query_map([id], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
    let tx = db.transaction()?;
    tx.execute("DELETE FROM games_fts WHERE rowid=?", [id])?;
    tx.execute("DELETE FROM games WHERE id=?", [id])?;
    tx.commit()?;
    drop(db);
    app.db.audit(u.who(), "delete_game", &title);
    let lib = app.cfg.library.clone();
    tokio::task::spawn_blocking(move || for r in roots { if let Err(e) = std::fs::remove_dir_all(lib.join(&r)) { tracing::warn!("removing {r}: {e}"); } });
    Ok(())
}

pub async fn delete(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    remove(&app, &u, id)?;
    Ok(Json(json!({"ok": true})))
}
