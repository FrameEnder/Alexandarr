//! Each person's library (favorites, played, not interested, downloaded, their own collections),
//! the shelves moderators curate for the front page, and trailer playback.
use crate::{
    auth::{Role, User},
    db::now,
    error::{AppError, Res, J},
    games::{fetch, mine_json, rule_games, visible},
    App,
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, types::Value as Sql, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

const MARKS: &[&str] = &["favorite", "played", "ignored"];

fn mark_kind(k: &str) -> Res<()> { if MARKS.contains(&k) { Ok(()) } else { Err(AppError::bad("kind must be favorite, played or ignored.")) } }

pub async fn set_mark(State(app): State<App>, u: User, Path((id, kind)): Path<(i64, String)>) -> Res<Json<Value>> {
    mark_kind(&kind)?;
    let db = app.db.get();
    visible(&db, &u, id)?;
    db.execute("INSERT OR IGNORE INTO marks VALUES(?,?,?,?)", params![u.id, id, kind, now()])?;
    // Not interested and liking a game can't both be true.
    if kind == "ignored" { db.execute("DELETE FROM marks WHERE user_id=? AND game_id=? AND kind='favorite'", params![u.id, id])?; }
    if kind == "favorite" { db.execute("DELETE FROM marks WHERE user_id=? AND game_id=? AND kind='ignored'", params![u.id, id])?; }
    Ok(Json(mine_json(&db, &u, id)?))
}

pub async fn clear_mark(State(app): State<App>, u: User, Path((id, kind)): Path<(i64, String)>) -> Res<Json<Value>> {
    mark_kind(&kind)?;
    let db = app.db.get();
    visible(&db, &u, id)?;
    db.execute("DELETE FROM marks WHERE user_id=? AND game_id=? AND kind=?", params![u.id, id, kind])?;
    Ok(Json(mine_json(&db, &u, id)?))
}

fn collections(db: &Connection, u: &User) -> Res<Vec<Value>> {
    let mut q = db.prepare_cached("SELECT c.id,c.name,c.updated_at,(SELECT COUNT(*) FROM collection_games cg JOIN games g ON g.id=cg.game_id AND g.status='active' WHERE cg.collection_id=c.id) FROM collections c WHERE c.user_id=? ORDER BY c.name COLLATE NOCASE")?;
    let list = q.query_map([u.id], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?)))?.collect::<Result<Vec<_>, _>>()?;
    list.into_iter().map(|(id, name, at, n)| {
        let covers = fetch(db, "JOIN collection_games cg ON cg.game_id=g.id AND cg.collection_id=? WHERE g.status='active' ORDER BY cg.at DESC LIMIT 4", [Sql::from(id)])?;
        Ok(json!({"id": id, "name": name, "updated_at": at, "count": n, "games": covers}))
    }).collect()
}

/// Counts for each section, and the person's collections.
pub async fn summary(State(app): State<App>, u: User) -> Res<Json<Value>> {
    let db = app.db.get();
    let n = |sql: &str| -> Res<i64> { Ok(db.query_row(sql, [u.id], |r| r.get(0))?) };
    let mark = |k: &str| n(&format!("SELECT COUNT(*) FROM marks m JOIN games g ON g.id=m.game_id AND g.status='active' WHERE m.user_id=? AND m.kind='{k}'"));
    Ok(Json(json!({"counts": {"favorite": mark("favorite")?, "played": mark("played")?, "ignored": mark("ignored")?,
        "downloaded": n("SELECT COUNT(DISTINCT d.game_id) FROM downloads d JOIN games g ON g.id=d.game_id AND g.status='active' WHERE d.user_id=?")?},
        "collections": collections(&db, &u)?})))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct ListQ { all: bool }

/// Every game in your library, small enough for a side list: anything you favorited, played, hid,
/// downloaded or collected. With all=true, every game in the archive, with the same fields.
pub async fn games(State(app): State<App>, u: User, Query(q): Query<ListQ>) -> Res<Json<Value>> {
    let db = app.db.get();
    let mine = "(m.fav OR m.played OR m.ignored OR d.at IS NOT NULL OR c.ids IS NOT NULL)";
    let sql = format!("SELECT g.id,g.title,g.platform,g.cover,g.header,g.hero,g.logo,COALESCE(m.fav,0),COALESCE(m.played,0),COALESCE(m.ignored,0),d.at,c.ids,v.at,
        (SELECT COALESCE(SUM(size),0) FROM versions WHERE game_id=g.id)
        FROM games g
        LEFT JOIN (SELECT game_id,MAX(kind='favorite') fav,MAX(kind='played') played,MAX(kind='ignored') ignored FROM marks WHERE user_id=?1 GROUP BY game_id) m ON m.game_id=g.id
        LEFT JOIN (SELECT game_id,MAX(at) at FROM downloads WHERE user_id=?1 GROUP BY game_id) d ON d.game_id=g.id
        LEFT JOIN (SELECT cg.game_id,group_concat(c.id) ids FROM collection_games cg JOIN collections c ON c.id=cg.collection_id AND c.user_id=?1 GROUP BY cg.game_id) c ON c.game_id=g.id
        LEFT JOIN views v ON v.user_id=?1 AND v.game_id=g.id
        WHERE g.status='active' {} ORDER BY g.sort_title", if q.all { String::new() } else { format!("AND {mine}") });
    let art = |h: Option<String>| crate::games::art_url(h);
    let list = db.prepare(&sql)?.query_map([u.id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "title": r.get::<_, String>(1)?, "platform": r.get::<_, String>(2)?,
        "art": {"cover": art(r.get(3)?), "header": art(r.get(4)?), "hero": art(r.get(5)?), "logo": art(r.get(6)?)},
        "favorite": r.get::<_, i64>(7)? == 1, "played": r.get::<_, i64>(8)? == 1, "ignored": r.get::<_, i64>(9)? == 1, "downloaded_at": r.get::<_, Option<i64>>(10)?,
        "collections": r.get::<_, Option<String>>(11)?.unwrap_or_default().split(',').filter_map(|x| x.parse::<i64>().ok()).collect::<Vec<_>>(),
        "viewed_at": r.get::<_, Option<i64>>(12)?, "size": r.get::<_, i64>(13)?})))?.collect::<Result<Vec<_>, _>>()?;
    let cols = db.prepare_cached("SELECT id,name FROM collections WHERE user_id=? ORDER BY name COLLATE NOCASE")?.query_map([u.id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "name": r.get::<_, String>(1)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"games": list, "collections": cols})))
}

#[derive(Deserialize, Default)]
#[serde(default)]
pub struct PageQ { page: Option<u32>, per_page: Option<u32> }

pub async fn section(State(app): State<App>, u: User, Path(name): Path<String>, Query(q): Query<PageQ>) -> Res<Json<Value>> {
    let db = app.db.get();
    let per = q.per_page.unwrap_or(60).clamp(1, 200);
    let page = q.page.unwrap_or(1).max(1);
    let off = (page - 1) as i64 * per as i64;
    let (tail, count) = match name.as_str() {
        "favorite" | "played" | "ignored" => (format!("JOIN marks m ON m.game_id=g.id AND m.user_id=?1 AND m.kind='{name}' WHERE g.status='active' ORDER BY m.at DESC"),
            format!("SELECT COUNT(*) FROM marks m JOIN games g ON g.id=m.game_id AND g.status='active' WHERE m.user_id=?1 AND m.kind='{name}'")),
        "downloaded" => ("JOIN (SELECT game_id,MAX(at) at FROM downloads WHERE user_id=?1 GROUP BY game_id) d ON d.game_id=g.id WHERE g.status='active' ORDER BY d.at DESC".into(),
            "SELECT COUNT(DISTINCT d.game_id) FROM downloads d JOIN games g ON g.id=d.game_id AND g.status='active' WHERE d.user_id=?1".into()),
        _ => return Err(AppError::not_found("That part of the library")),
    };
    let total: i64 = db.query_row(&count, [u.id], |r| r.get(0))?;
    let games = fetch(&db, &format!("{tail} LIMIT {per} OFFSET {off}"), [Sql::from(u.id)])?;
    Ok(Json(json!({"total": total, "page": page, "per_page": per, "games": games})))
}

// ---- Collections: each person's own named groups ----

#[derive(Deserialize)]
pub struct NewCollection { name: String, #[serde(default)] game_id: Option<i64> }

fn collection_name(s: &str) -> Res<String> {
    let s = s.trim();
    if s.is_empty() || s.chars().count() > 80 { return Err(AppError::bad("A collection needs a name of up to 80 characters.")); }
    Ok(s.to_string())
}

fn own(db: &Connection, u: &User, id: i64) -> Res<String> {
    db.query_row("SELECT name FROM collections WHERE id=? AND user_id=?", [id, u.id], |r| r.get(0)).optional()?.ok_or_else(|| AppError::not_found("That collection"))
}

pub async fn list_collections(State(app): State<App>, u: User) -> Res<Json<Value>> { Ok(Json(json!(collections(&app.db.get(), &u)?))) }

pub async fn create_collection(State(app): State<App>, u: User, J(b): J<NewCollection>) -> Res<(StatusCode, Json<Value>)> {
    let name = collection_name(&b.name)?;
    let db = app.db.get();
    if db.query_row("SELECT COUNT(*) FROM collections WHERE user_id=?", [u.id], |r| r.get::<_, i64>(0))? >= 200 { return Err(AppError::bad("You can have at most 200 collections.")); }
    if db.query_row("SELECT 1 FROM collections WHERE user_id=? AND name=? COLLATE NOCASE", params![u.id, name], |_| Ok(())).optional()?.is_some() { return Err(AppError::conflict("You already have a collection with that name.")); }
    if let Some(g) = b.game_id { visible(&db, &u, g)?; }
    let t = now();
    db.execute("INSERT INTO collections(user_id,name,created_at,updated_at) VALUES(?,?,?,?)", params![u.id, name, t, t])?;
    let id = db.last_insert_rowid();
    if let Some(g) = b.game_id { db.execute("INSERT OR IGNORE INTO collection_games VALUES(?,?,?)", params![id, g, t])?; }
    Ok((StatusCode::CREATED, Json(json!({"id": id, "name": name}))))
}

pub async fn get_collection(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = app.db.get();
    let name = own(&db, &u, id)?;
    let games = fetch(&db, "JOIN collection_games cg ON cg.game_id=g.id AND cg.collection_id=? WHERE g.status='active' ORDER BY cg.at DESC", [Sql::from(id)])?;
    Ok(Json(json!({"id": id, "name": name, "games": games})))
}

#[derive(Deserialize)]
pub struct Rename { name: String }

pub async fn rename_collection(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<Rename>) -> Res<Json<Value>> {
    let name = collection_name(&b.name)?;
    let db = app.db.get();
    own(&db, &u, id)?;
    if db.query_row("SELECT 1 FROM collections WHERE user_id=? AND name=? COLLATE NOCASE AND id<>?", params![u.id, name, id], |_| Ok(())).optional()?.is_some() { return Err(AppError::conflict("You already have a collection with that name.")); }
    db.execute("UPDATE collections SET name=?,updated_at=? WHERE id=?", params![name, now(), id])?;
    Ok(Json(json!({"id": id, "name": name})))
}

pub async fn delete_collection(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = app.db.get();
    own(&db, &u, id)?;
    db.execute("DELETE FROM collections WHERE id=?", [id])?;
    Ok(Json(json!({"ok": true})))
}

pub async fn add_to_collection(State(app): State<App>, u: User, Path((id, game)): Path<(i64, i64)>) -> Res<Json<Value>> {
    let db = app.db.get();
    own(&db, &u, id)?;
    visible(&db, &u, game)?;
    db.execute("INSERT OR IGNORE INTO collection_games VALUES(?,?,?)", params![id, game, now()])?;
    db.execute("UPDATE collections SET updated_at=? WHERE id=?", params![now(), id])?;
    Ok(Json(mine_json(&db, &u, game)?))
}

pub async fn remove_from_collection(State(app): State<App>, u: User, Path((id, game)): Path<(i64, i64)>) -> Res<Json<Value>> {
    let db = app.db.get();
    own(&db, &u, id)?;
    db.execute("DELETE FROM collection_games WHERE collection_id=? AND game_id=?", params![id, game])?;
    Ok(Json(mine_json(&db, &u, game)?))
}

// ---- Shelves: rows moderators set up for everyone's front page ----

struct Shelf { id: i64, title: String, note: String, rule: Option<Value> }

fn shelves(db: &Connection) -> Res<Vec<Shelf>> {
    Ok(db.prepare_cached("SELECT id,title,note,rule FROM shelves ORDER BY pos,id")?
        .query_map([], |r| Ok(Shelf { id: r.get(0)?, title: r.get(1)?, note: r.get(2)?, rule: r.get::<_, Option<String>>(3)?.and_then(|s| serde_json::from_str(&s).ok()) }))?.collect::<Result<_, _>>()?)
}

fn shelf_games(db: &Connection, u: &User, s: &Shelf, limit: u32) -> Res<Vec<Value>> {
    match &s.rule {
        Some(r) => rule_games(db, u, r, limit),
        None => fetch(db, &format!("JOIN shelf_games s ON s.game_id=g.id AND s.shelf_id=? WHERE g.status='active' ORDER BY s.pos LIMIT {limit}"), [Sql::from(s.id)]),
    }
}

fn shelf_json(db: &Connection, u: &User, s: &Shelf, limit: u32) -> Res<Value> {
    Ok(json!({"id": s.id, "title": s.title, "note": s.note, "rule": s.rule, "games": shelf_games(db, u, s, limit)?}))
}

/// Every shelf with its first games, as the front page shows them. Empty shelves are left out.
pub fn shelves_json(db: &Connection, u: &User, limit: u32) -> Res<Vec<Value>> {
    let mut out = vec![];
    for s in shelves(db)? { let v = shelf_json(db, u, &s, limit)?; if v["games"].as_array().is_some_and(|a| !a.is_empty()) || u.role >= Role::Mod { out.push(v); } }
    Ok(out)
}

pub async fn list_shelves(State(app): State<App>, u: User) -> Res<Json<Value>> { Ok(Json(json!(shelves_json(&app.db.get(), &u, 12)?))) }

fn one_shelf(db: &Connection, id: i64) -> Res<Shelf> { shelves(db)?.into_iter().find(|s| s.id == id).ok_or_else(|| AppError::not_found("That shelf")) }

pub async fn get_shelf(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = app.db.get();
    let s = one_shelf(&db, id)?;
    Ok(Json(shelf_json(&db, &u, &s, 200)?))
}

/// title, note, rule (null for a hand-picked shelf, or the search it fills itself from) and games (hand-picked order).
fn apply_shelf(db: &Connection, u: &User, id: i64, b: &serde_json::Map<String, Value>) -> Res<()> {
    for (k, v) in b {
        match k.as_str() {
            "title" => { let t = v.as_str().unwrap_or("").trim(); if t.is_empty() || t.chars().count() > 100 { return Err(AppError::bad("A shelf needs a title of up to 100 characters.")); } db.execute("UPDATE shelves SET title=? WHERE id=?", params![t, id])?; }
            "note" => { let t = v.as_str().ok_or_else(|| AppError::bad("note must be text."))?.trim(); if t.chars().count() > 400 { return Err(AppError::bad("The note can be at most 400 characters.")); } db.execute("UPDATE shelves SET note=? WHERE id=?", params![t, id])?; }
            "rule" => {
                let r = match v {
                    Value::Null => None,
                    Value::Object(o) => {
                        let allowed = ["q", "tags", "genres", "features", "platform", "from", "to", "sort"];
                        if let Some(bad) = o.keys().find(|k| !allowed.contains(&k.as_str())) { return Err(AppError::bad(format!("{bad} can't be part of a shelf's search."))); }
                        if o.values().any(|x| !x.is_string()) { return Err(AppError::bad("Each part of a shelf's search must be text.")); }
                        Some(serde_json::to_string(o)?)
                    }
                    _ => return Err(AppError::bad("rule must be a search or null.")),
                };
                db.execute("UPDATE shelves SET rule=? WHERE id=?", params![r, id])?;
            }
            "games" => {
                let ids: Vec<i64> = v.as_array().filter(|a| a.len() <= 200).ok_or_else(|| AppError::bad("games must be a list of at most 200 game ids."))?.iter().map(|x| x.as_i64().ok_or_else(|| AppError::bad("games must be a list of game ids."))).collect::<Res<_>>()?;
                for g in &ids { visible(db, u, *g)?; }
                db.execute("DELETE FROM shelf_games WHERE shelf_id=?", [id])?;
                for (i, g) in ids.iter().enumerate() { db.execute("INSERT OR IGNORE INTO shelf_games VALUES(?,?,?)", params![id, g, i as i64])?; }
            }
            _ => return Err(AppError::bad(format!("{k} is not part of a shelf."))),
        }
    }
    db.execute("UPDATE shelves SET updated_at=? WHERE id=?", params![now(), id])?;
    Ok(())
}

pub async fn create_shelf(State(app): State<App>, u: User, J(b): J<serde_json::Map<String, Value>>) -> Res<(StatusCode, Json<Value>)> {
    u.need(Role::Mod)?;
    let mut db = app.db.get();
    let tx = db.transaction()?;
    let t = now();
    tx.execute("INSERT INTO shelves(title,note,pos,created_by,created_at,updated_at) VALUES('',?,(SELECT COALESCE(MAX(pos),0)+1 FROM shelves),?,?,?)", params!["", u.id, t, t])?;
    let id = tx.last_insert_rowid();
    if !b.contains_key("title") { return Err(AppError::bad("A shelf needs a title of up to 100 characters.")); }
    apply_shelf(&tx, &u, id, &b)?;
    tx.commit()?;
    let s = one_shelf(&db, id)?;
    drop(db);
    app.db.audit(u.who(), "create_shelf", &s.title);
    let db = app.db.get();
    Ok((StatusCode::CREATED, Json(shelf_json(&db, &u, &s, 200)?)))
}

pub async fn edit_shelf(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<serde_json::Map<String, Value>>) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    let mut db = app.db.get();
    one_shelf(&db, id)?;
    let tx = db.transaction()?;
    apply_shelf(&tx, &u, id, &b)?;
    tx.commit()?;
    let s = one_shelf(&db, id)?;
    Ok(Json(shelf_json(&db, &u, &s, 200)?))
}

pub async fn delete_shelf(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    let title = { let db = app.db.get(); let s = one_shelf(&db, id)?; db.execute("DELETE FROM shelves WHERE id=?", [id])?; s.title };
    app.db.audit(u.who(), "delete_shelf", &title);
    Ok(Json(json!({"ok": true})))
}

pub async fn add_to_shelf(State(app): State<App>, u: User, Path((id, game)): Path<(i64, i64)>) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    let db = app.db.get();
    let s = one_shelf(&db, id)?;
    if s.rule.is_some() { return Err(AppError::bad("This shelf fills itself from a search. Change its search instead.")); }
    visible(&db, &u, game)?;
    db.execute("INSERT OR IGNORE INTO shelf_games VALUES(?,?,(SELECT COALESCE(MAX(pos),0)+1 FROM shelf_games WHERE shelf_id=?1))", params![id, game])?;
    Ok(Json(json!({"ok": true})))
}

pub async fn remove_from_shelf(State(app): State<App>, u: User, Path((id, game)): Path<(i64, i64)>) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    let db = app.db.get();
    one_shelf(&db, id)?;
    db.execute("DELETE FROM shelf_games WHERE shelf_id=? AND game_id=?", params![id, game])?;
    Ok(Json(json!({"ok": true})))
}

#[derive(Deserialize)]
pub struct Order { ids: Vec<i64> }

pub async fn order_shelves(State(app): State<App>, u: User, J(b): J<Order>) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    let mut db = app.db.get();
    let tx = db.transaction()?;
    for (i, id) in b.ids.iter().enumerate() { tx.execute("UPDATE shelves SET pos=? WHERE id=?", params![i as i64, id])?; }
    tx.commit()?;
    Ok(Json(json!({"ok": true})))
}

// ---- Trailers ----

/// Plays Steam trailers through this server, so every app can show them without reaching Steam itself.
/// Playlists are rewritten to point back here.
pub async fn steam_trailer(State(app): State<App>, _u: User, Path(path): Path<String>, h: HeaderMap) -> Res<Response> {
    let path = crate::meta::providers::steam_video_path(&path).ok_or_else(|| AppError::not_found("That trailer"))?;
    let range = h.get(header::RANGE).and_then(|v| v.to_str().ok());
    let r = app.providers().steam_video(&path, range).await.map_err(|e| AppError::new(StatusCode::BAD_GATEWAY, "upstream", format!("Steam didn't send the trailer: {e}")))?;
    let status = StatusCode::from_u16(r.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() { return Err(AppError::new(StatusCode::BAD_GATEWAY, "upstream", format!("Steam answered {status} for that trailer."))); }
    let mut out = Response::builder().status(status).header(header::CACHE_CONTROL, "private, max-age=86400");
    for k in [header::CONTENT_TYPE, header::CONTENT_RANGE, header::ACCEPT_RANGES] { if let Some(v) = r.headers().get(&k) { out = out.header(k, v.clone()); } }
    if path.ends_with(".m3u8") || path.ends_with(".mpd") {
        let text = r.text().await.map_err(|e| AppError::new(StatusCode::BAD_GATEWAY, "upstream", e.to_string()))?;
        let mut t = text;
        for host in ["video.akamai", "video.fastly", "video.cloudflare"] { t = t.replace(&format!("https://{host}.steamstatic.com/store_trailers/"), "/api/v1/trailers/steam/"); }
        return Ok(out.header(header::CONTENT_TYPE, if path.ends_with(".m3u8") { "application/vnd.apple.mpegurl" } else { "application/dash+xml" }).body(Body::from(t)).unwrap().into_response());
    }
    if let Some(n) = r.content_length() { out = out.header(header::CONTENT_LENGTH, n); }
    Ok(out.body(Body::from_stream(r.bytes_stream())).unwrap().into_response())
}

/// What a device needs to find games it already has: every file's size, the SHA-256 of its first chunk and of
/// all its chunk hashes together, and the SHA-1 of ROMs inside archives. A device only reads files whose size
/// matches, so even a whole computer is quick to check.
pub async fn fingerprints(State(app): State<App>, _u: User) -> Res<Json<Value>> {
    let app2 = app.clone();
    let v = tokio::task::spawn_blocking(move || -> Res<Value> {
        let db = app2.db.get();
        let chunk = crate::files::CHUNK as i64;
        let mut versions = serde_json::Map::new();
        let mut q = db.prepare("SELECT v.id,v.game_id,g.title,v.label,v.kind,g.platform,v.file_count FROM versions v JOIN games g ON g.id=v.game_id WHERE g.status='active' AND v.chunk_size=?")?;
        let mut rows = q.query([chunk])?;
        while let Some(r) = rows.next()? {
            versions.insert(r.get::<_, i64>(0)?.to_string(), json!({"game_id": r.get::<_, i64>(1)?, "title": r.get::<_, String>(2)?, "label": r.get::<_, String>(3)?,
                "kind": r.get::<_, String>(4)?, "platform": r.get::<_, String>(5)?, "files": r.get::<_, i64>(6)?}));
        }
        let mut files = vec![];
        let mut q = db.prepare("SELECT f.version_id,f.idx,f.path,f.size,f.hashes FROM version_files f JOIN versions v ON v.id=f.version_id JOIN games g ON g.id=v.game_id WHERE g.status='active' AND v.chunk_size=? AND f.size>0")?;
        let mut rows = q.query([chunk])?;
        while let Some(r) = rows.next()? {
            let h: Vec<u8> = r.get(4)?;
            if h.len() < 32 { continue; }
            files.push(json!({"v": r.get::<_, i64>(0)?, "i": r.get::<_, i64>(1)?, "p": r.get::<_, String>(2)?, "s": r.get::<_, i64>(3)?,
                "f": crate::auth::hex(&h[..32]), "w": crate::auth::hex(&crate::files::sha256(&h))}));
        }
        let mut inner = vec![];
        let mut q = db.prepare("SELECT h.version_id,h.idx,h.inner,h.size,h.sha1 FROM file_hashes h JOIN versions v ON v.id=h.version_id JOIN games g ON g.id=v.game_id WHERE g.status='active' AND h.inner<>'' AND h.size>0 AND h.sha1<>''")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            inner.push(json!({"v": r.get::<_, i64>(0)?, "i": r.get::<_, i64>(1)?, "p": r.get::<_, String>(2)?, "s": r.get::<_, i64>(3)?, "h": r.get::<_, String>(4)?.to_lowercase()}));
        }
        Ok(json!({"chunk": chunk, "versions": versions, "files": files, "inner": inner}))
    }).await??;
    Ok(Json(v))
}
