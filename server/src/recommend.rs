//! Recommendations, built the way a store does it from what it knows:
//!
//! * **What each game is.** Its tags (earlier tags count more), genres, developer, publisher, platform,
//!   play features and decade become a weighted list. Rare traits count more than common ones, so
//!   "Metroidvania" says more than "Singleplayer".
//! * **What this person did.** Downloads, favorites, games marked played, collections and pages they
//!   kept opening, each with its own weight. Older activity fades. "Not interested" pushes away.
//! * **What everyone else did.** Games that turn up together in other people's downloads, favorites,
//!   played lists and collections are linked, like "people who got this also got".
//! * **Quality and freshness.** Rating, how often a game is downloaded and whether it was just added.
//!
//! The top results are then spread out so one series, tag or platform doesn't fill the row, and each
//! carries the reason it was picked.
use crate::{
    auth::User,
    db::now,
    error::Res,
    games::fetch_ids,
    App,
};
use axum::{
    extract::{Path, Query, State},
    Json,
};
use rusqlite::Connection;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

struct Item { id: i64, title: String, feats: Vec<(u32, f32)>, rating: Option<f32>, downloads: f32, created: i64, platform: String, dev: Option<u32>, top_tag: Option<u32> }

/// Every visible game as a weighted list of traits.
pub struct Model { items: Vec<Item>, at: HashMap<i64, usize>, names: Vec<(char, String)>, max_dl: f32 }

fn norm(v: &mut [(u32, f32)]) {
    let n = v.iter().map(|x| x.1 * x.1).sum::<f32>().sqrt();
    if n > 0.0 { for x in v.iter_mut() { x.1 /= n; } }
}

/// Like dot, counting only what a person would call taste: tags, genres and developers.
fn taste_dot(m: &Model, a: &[(u32, f32)], b: &[(u32, f32)]) -> f32 {
    let (mut i, mut j, mut s) = (0, 0, 0.0);
    while i < a.len() && j < b.len() {
        match a[i].0.cmp(&b[j].0) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => { if matches!(m.names[a[i].0 as usize].0, 't' | 'g' | 'd') { s += a[i].1 * b[j].1; } i += 1; j += 1; }
        }
    }
    s
}

fn dot(a: &[(u32, f32)], b: &[(u32, f32)]) -> f32 {
    let (mut i, mut j, mut s) = (0, 0, 0.0);
    while i < a.len() && j < b.len() {
        match a[i].0.cmp(&b[j].0) { std::cmp::Ordering::Less => i += 1, std::cmp::Ordering::Greater => j += 1, std::cmp::Ordering::Equal => { s += a[i].1 * b[j].1; i += 1; j += 1; } }
    }
    s
}

impl Model {
    pub fn build(db: &Connection) -> Res<Self> {
        let mut items = vec![];
        let mut at = HashMap::new();
        let mut q = db.prepare("SELECT g.id,g.title,g.platform,g.developer,g.publisher,g.release_date,g.rating,g.created_at,(SELECT COUNT(*) FROM downloads WHERE game_id=g.id) FROM games g WHERE g.status='active'")?;
        let rows = q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, String>(4)?, r.get::<_, String>(5)?, r.get::<_, Option<i64>>(6)?, r.get::<_, i64>(7)?, r.get::<_, i64>(8)?)))?;
        let mut ids: HashMap<String, u32> = HashMap::new();
        let mut names: Vec<(char, String)> = vec![];
        let mut raw: Vec<Vec<(u32, f32)>> = vec![];
        let mut intern = |kind: char, name: &str| -> u32 {
            let key = format!("{kind}:{}", name.trim().to_lowercase());
            *ids.entry(key).or_insert_with(|| { names.push((kind, name.trim().to_string())); (names.len() - 1) as u32 })
        };
        for r in rows {
            let (id, title, platform, dev, publ, date, rating, created, dl) = r?;
            let mut f = vec![(intern('s', &platform), 0.7)];
            let devs: Vec<&str> = dev.split(',').map(str::trim).filter(|s| !s.is_empty()).collect();
            let d0 = devs.first().map(|d| intern('d', d));
            for d in &devs { f.push((intern('d', d), 1.0)); }
            for p in publ.split(',').map(str::trim).filter(|s| !s.is_empty() && !devs.iter().any(|d| d.eq_ignore_ascii_case(s))) { f.push((intern('p', p), 0.4)); }
            if let Some(y) = date.get(..3).filter(|y| y.chars().all(|c| c.is_ascii_digit())) { f.push((intern('e', &format!("{y}0s")), 0.25)); }
            at.insert(id, items.len());
            items.push(Item { id, title, feats: vec![], rating: rating.map(|r| r as f32), downloads: dl as f32, created, platform, dev: d0, top_tag: None });
            raw.push(f);
        }
        let mut q = db.prepare("SELECT t.game_id,t.kind,t.name,t.pos FROM game_terms t JOIN games g ON g.id=t.game_id AND g.status='active' ORDER BY t.game_id,t.kind,t.pos")?;
        for r in q.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, i64>(3)?)))? {
            let (gid, kind, name, pos) = r?;
            let Some(&i) = at.get(&gid) else { continue };
            let (k, w) = match kind.as_str() { "tag" if pos < 20 => ('t', 1.0 / (1.0 + pos as f32 * 0.35).sqrt()), "genre" => ('g', 0.8), "feature" => ('f', 0.25), _ => continue };
            let id = intern(k, &name);
            if k == 't' && items[i].top_tag.is_none() { items[i].top_tag = Some(id); }
            raw[i].push((id, w));
        }
        // Rare traits say more about a game than ones nearly every game has.
        let mut df = vec![0u32; names.len()];
        for f in &raw { let mut seen = HashSet::new(); for (id, _) in f { if seen.insert(*id) { df[*id as usize] += 1; } } }
        let n = items.len() as f32;
        for (it, mut f) in items.iter_mut().zip(raw) {
            f.sort_by_key(|x| x.0);
            f.dedup_by(|b, a| { if a.0 == b.0 { a.1 = a.1.max(b.1); true } else { false } });
            for x in f.iter_mut() { x.1 *= ((n + 1.0) / (df[x.0 as usize] as f32 + 1.0)).ln() + 0.15; }
            norm(&mut f);
            it.feats = f;
        }
        let max_dl = items.iter().map(|i| i.downloads).fold(0.0, f32::max);
        Ok(Self { items, at, names, max_dl })
    }

    fn item(&self, id: i64) -> Option<&Item> { self.at.get(&id).map(|&i| &self.items[i]) }
}

/// How strongly one person is drawn to each game, and the strongest thing they did with it.
#[derive(Default)]
struct Signals { score: HashMap<i64, (f32, &'static str, f32)>, owned: HashSet<i64>, ignored: HashSet<i64> }

fn fade(age_secs: i64, half_life_days: f32) -> f32 { (0.5f32).powf(age_secs.max(0) as f32 / 86400.0 / half_life_days).max(0.3) }

fn signals(db: &Connection, user: i64) -> Res<Signals> {
    let t = now();
    let mut s = Signals::default();
    // The reason shown later names the strongest thing the person did with a game.
    let add = |s: &mut Signals, g: i64, w: f32, verb: &'static str| {
        let e = s.score.entry(g).or_insert((0.0, verb, 0.0));
        e.0 += w;
        if w > e.2 { e.1 = verb; e.2 = w; }
    };
    let mut q = db.prepare_cached("SELECT game_id,COUNT(*),MAX(at) FROM downloads WHERE user_id=? GROUP BY game_id")?;
    for r in q.query_map([user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
        let (g, n, at) = r?;
        add(&mut s, g, (3.0 + 0.5 * (n - 1).min(2) as f32) * fade(t - at, 180.0), "downloaded");
        s.owned.insert(g);
    }
    let mut q = db.prepare_cached("SELECT game_id,kind,at FROM marks WHERE user_id=?")?;
    for r in q.query_map([user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?)))? {
        let (g, k, at) = r?;
        match k.as_str() {
            "favorite" => { add(&mut s, g, 4.0, "favorited"); s.owned.insert(g); }
            "played" => { add(&mut s, g, 2.5 * fade(t - at, 365.0), "played"); s.owned.insert(g); }
            _ => { s.ignored.insert(g); }
        }
    }
    let mut q = db.prepare_cached("SELECT cg.game_id,MAX(cg.at) FROM collection_games cg JOIN collections c ON c.id=cg.collection_id WHERE c.user_id=? GROUP BY cg.game_id")?;
    for r in q.query_map([user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? { let (g, _) = r?; add(&mut s, g, 1.5, "collected"); }
    let mut q = db.prepare_cached("SELECT game_id,n,at FROM views WHERE user_id=?")?;
    for r in q.query_map([user], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?)))? {
        let (g, n, at) = r?;
        if n >= 2 { add(&mut s, g, 0.6 * (n.min(4) as f32 / 4.0) * fade(t - at, 45.0), "looked at"); }
    }
    for g in s.ignored.clone() { s.score.insert(g, (-3.0, "not interested", 0.0)); }
    Ok(s)
}

/// For every other person, the games they showed interest in.
fn everyone(db: &Connection, except: i64) -> Res<HashMap<i64, Vec<i64>>> {
    let mut m: HashMap<i64, HashSet<i64>> = HashMap::new();
    let mut q = db.prepare_cached("SELECT user_id,game_id FROM downloads WHERE user_id IS NOT NULL AND user_id<>?1 UNION SELECT user_id,game_id FROM marks WHERE kind<>'ignored' AND user_id<>?1
        UNION SELECT c.user_id,cg.game_id FROM collection_games cg JOIN collections c ON c.id=cg.collection_id WHERE c.user_id<>?1")?;
    for r in q.query_map([except], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)))? { let (u, g) = r?; m.entry(u).or_default().insert(g); }
    Ok(m.into_iter().map(|(u, s)| (u, s.into_iter().collect())).collect())
}

pub struct Pick { pub id: i64, pub reason: String, pub tags: Vec<String> }

/// Ranks every game this person hasn't got yet. `skip` holds more games to leave out.
pub fn recommend(db: &Connection, m: &Model, user: i64, limit: usize, skip: &HashSet<i64>) -> Res<(Vec<Pick>, Vec<String>)> {
    let s = signals(db, user)?;
    let mut profile: HashMap<u32, f32> = HashMap::new();
    let mut strongest: Vec<(i64, f32, &'static str)> = s.score.iter().filter_map(|(g, (w, v, _))| m.item(*g).map(|_| (*g, *w, *v))).collect();
    strongest.sort_by(|a, b| b.1.abs().total_cmp(&a.1.abs()));
    strongest.truncate(80);
    for (g, w, _) in &strongest { for (f, x) in &m.item(*g).unwrap().feats { *profile.entry(*f).or_default() += w * x; } }
    let pn = profile.values().map(|x| x * x).sum::<f32>().sqrt();
    let positive: Vec<(i64, f32, &'static str)> = strongest.iter().filter(|x| x.1 > 0.0).cloned().collect();
    let cold = positive.is_empty();
    let mut pv: Vec<(u32, f32)> = profile.iter().map(|(k, v)| (*k, v / pn.max(1e-6))).collect();
    pv.sort_by_key(|x| x.0);

    // People who share this person's games, and what else they have.
    let mut together: HashMap<i64, f32> = HashMap::new();
    let mut why_together: HashMap<i64, (f32, i64)> = HashMap::new();
    if !cold {
        let mine: HashMap<i64, f32> = positive.iter().map(|x| (x.0, x.1)).collect();
        let all = everyone(db, user)?;
        let mut count: HashMap<i64, f32> = HashMap::new();
        for set in all.values() { for g in set { *count.entry(*g).or_default() += 1.0; } }
        for set in all.values() {
            let shared: Vec<(i64, f32)> = set.iter().filter_map(|g| mine.get(g).map(|w| (*g, *w))).collect();
            if shared.is_empty() { continue; }
            let overlap: f32 = shared.iter().map(|x| x.1).sum();
            let best = shared.iter().max_by(|a, b| a.1.total_cmp(&b.1)).unwrap().0;
            for y in set {
                let c = overlap / ((count[y]).sqrt() * (set.len() as f32).sqrt());
                *together.entry(*y).or_default() += c;
                let e = why_together.entry(*y).or_insert((0.0, best));
                if c > e.0 { *e = (c, best); }
            }
        }
        let top = together.values().cloned().fold(0.0, f32::max);
        if top > 0.0 { for v in together.values_mut() { *v /= top; } }
    }

    let t = now();
    let day = t / 86400;
    let mut scored: Vec<(usize, f32, f32, f32)> = m.items.iter().enumerate().filter(|(_, it)| !s.owned.contains(&it.id) && !s.ignored.contains(&it.id) && !skip.contains(&it.id)).map(|(i, it)| {
        let q = it.rating.unwrap_or(65.0) / 100.0;
        let pop = if m.max_dl > 0.0 { (1.0 + it.downloads).ln() / (1.0 + m.max_dl).ln() } else { 0.0 };
        let fresh = if t - it.created < 21 * 86400 { 0.04 } else { 0.0 };
        if cold {
            // Nothing to go on yet: well-rated and popular games, shuffled a little each day.
            let jitter = (((it.id * 7919 + day) * 104729) % 1000) as f32 / 1000.0;
            (i, 0.5 * q + 0.35 * pop + 0.15 * jitter + fresh, 0.0, 0.0)
        } else {
            let c = dot(&pv, &it.feats);
            let co = together.get(&it.id).copied().unwrap_or(0.0);
            (i, 0.62 * c + 0.22 * co + 0.10 * q + 0.06 * pop + fresh, c, co)
        }
    }).collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    scored.truncate(limit * 8 + 40);

    // Spread the picks out so one tag, maker or platform doesn't fill the row.
    let mut out: Vec<Pick> = vec![];
    let (mut tags, mut devs, mut plats): (HashMap<u32, u32>, HashMap<u32, u32>, HashMap<&str, u32>) = Default::default();
    while out.len() < limit && !scored.is_empty() {
        let (k, _) = scored.iter().enumerate().map(|(k, x)| {
            let it = &m.items[x.0];
            let pen = 0.10 * it.top_tag.map_or(0, |t| tags.get(&t).copied().unwrap_or(0)) as f32
                + 0.12 * it.dev.map_or(0, |d| devs.get(&d).copied().unwrap_or(0)) as f32
                + 0.04 * plats.get(it.platform.as_str()).copied().unwrap_or(0).saturating_sub(2) as f32;
            (k, x.1 - pen)
        }).max_by(|a, b| a.1.total_cmp(&b.1)).unwrap();
        let (i, _, c, co) = scored.remove(k);
        let it = &m.items[i];
        if let Some(t) = it.top_tag { *tags.entry(t).or_default() += 1; }
        if let Some(d) = it.dev { *devs.entry(d).or_default() += 1; }
        *plats.entry(it.platform.as_str()).or_default() += 1;
        // The traits this game shares with the person's taste.
        let mut shared: Vec<(f32, u32)> = it.feats.iter().filter_map(|(f, x)| profile.get(f).filter(|p| **p > 0.0).map(|p| (p * x, *f))).filter(|x| matches!(m.names[x.1 as usize].0, 't' | 'g')).collect();
        shared.sort_by(|a, b| b.0.total_cmp(&a.0));
        let tags_out: Vec<String> = shared.iter().take(3).map(|x| m.names[x.1 as usize].1.clone()).collect();
        let reason = if cold {
            if it.rating.is_some_and(|r| r >= 80.0) { "Highly rated".to_string() } else if it.downloads > 0.0 { "Popular on this server".into() } else { "Something to try".into() }
        } else {
            // Name a game only when it shares real traits with this one, not just a platform or decade.
            let best = positive.iter().take(40).map(|(g, w, v)| (w.min(4.0) / 4.0 * taste_dot(m, &m.item(*g).unwrap().feats, &it.feats), *g, *v)).max_by(|a, b| a.0.total_cmp(&b.0));
            match (best, why_together.get(&it.id)) {
                (_, Some((_, g))) if co * 0.22 > c * 0.62 => format!("Also liked by people who have {}", m.item(*g).map_or("", |x| &x.title)),
                (Some((v, g, verb)), _) if v > 0.04 => format!("Because you {verb} {}", m.item(g).map_or("", |x| &x.title)),
                _ if !tags_out.is_empty() => format!("Matches your interest in {}", tags_out.join(", ")),
                _ if it.rating.is_some_and(|r| r >= 80.0) => "Highly rated".into(),
                _ if it.downloads > 0.0 => "Popular on this server".into(),
                _ => "Something new to try".into(),
            }
        };
        out.push(Pick { id: it.id, reason, tags: tags_out });
    }
    let mut taste: Vec<(&u32, &f32)> = profile.iter().filter(|(f, w)| **w > 0.0 && m.names[**f as usize].0 == 't').collect();
    taste.sort_by(|a, b| b.1.total_cmp(a.1));
    Ok((out, taste.into_iter().take(3).map(|x| m.names[*x.0 as usize].1.clone()).collect()))
}

/// Games most like one game, by traits and by who else has both.
pub fn similar(db: &Connection, m: &Model, id: i64, limit: usize) -> Res<Vec<i64>> {
    let Some(base) = m.item(id) else { return Ok(vec![]) };
    let all = everyone(db, -1)?;
    let mut with: HashMap<i64, f32> = HashMap::new();
    let mut count: HashMap<i64, f32> = HashMap::new();
    for set in all.values() { for g in set { *count.entry(*g).or_default() += 1.0; } }
    for set in all.values().filter(|s| s.contains(&id)) { for g in set { *with.entry(*g).or_default() += 1.0; } }
    let n = count.get(&id).copied().unwrap_or(0.0);
    let mut v: Vec<(i64, f32)> = m.items.iter().filter(|it| it.id != id).map(|it| {
        let co = with.get(&it.id).map_or(0.0, |w| w / (n * count[&it.id]).sqrt().max(1.0));
        (it.id, dot(&base.feats, &it.feats) + 0.35 * co + 0.03 * it.rating.unwrap_or(65.0) / 100.0)
    }).filter(|x| x.1 > 0.05).collect();
    v.sort_by(|a, b| b.1.total_cmp(&a.1));
    Ok(v.into_iter().take(limit).map(|x| x.0).collect())
}

/// The games, in the order given, each with why it was picked.
pub fn games_for(db: &Connection, picks: &[Pick]) -> Res<Vec<Value>> {
    let mut v = fetch_ids(db, &picks.iter().map(|p| p.id).collect::<Vec<_>>())?;
    for (g, p) in v.iter_mut().zip(picks) { g["reason"] = json!({"text": p.reason, "tags": p.tags}); }
    Ok(v)
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct RecQ { limit: Option<usize>, queue: bool, skip: String }

pub async fn list(State(app): State<App>, u: User, Query(q): Query<RecQ>) -> Res<Json<Value>> {
    let db = app.db.get();
    let m = Model::build(&db)?;
    let mut skip: HashSet<i64> = q.skip.split(',').filter_map(|x| x.trim().parse().ok()).collect();
    if q.queue {
        // A discovery queue shows games the person hasn't looked at lately.
        let mut s = db.prepare_cached("SELECT game_id FROM views WHERE user_id=? AND at>?")?;
        skip.extend(s.query_map(rusqlite::params![u.id, now() - 30 * 86400], |r| r.get::<_, i64>(0))?.flatten());
    }
    let (picks, taste) = recommend(&db, &m, u.id, q.limit.unwrap_or(if q.queue { 12 } else { 24 }).clamp(1, 60), &skip)?;
    Ok(Json(json!({"games": games_for(&db, &picks)?, "taste": taste})))
}

pub async fn related(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = app.db.get();
    crate::games::visible(&db, &u, id)?;
    let m = Model::build(&db)?;
    Ok(Json(json!(fetch_ids(&db, &similar(&db, &m, id, 8)?)?)))
}
