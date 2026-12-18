//! RetroAchievements: which games have achievements, what they are, and how far each person has got.
//!
//! An admin adds a RetroAchievements web API key. The server then fetches each system's list of games
//! with achievements, and finds each archive game in it: by the checksum RetroAchievements uses for
//! cartridge games, or else by title. People add their own RetroAchievements username to see progress.
use crate::{
    auth::User,
    db::now,
    error::{AppError, Res, J},
    games::visible,
    App,
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

const API: &str = "https://retroachievements.org/API/";
const MEDIA: &str = "https://media.retroachievements.org/";
/// System lists are fetched again after a week.
const LIST_AGE: i64 = 7 * 86400;

/// RetroAchievements' number for each system.
pub fn console(platform: &str) -> Option<u32> {
    Some(match platform {
        "Mega Drive / Genesis" => 1, "Nintendo 64" => 2, "SNES" => 3, "Game Boy" => 4, "Game Boy Advance" => 5, "Game Boy Color" => 6, "NES" => 7,
        "TurboGrafx-16" => 8, "Sega CD" => 9, "Sega 32X" => 10, "Master System" => 11, "PlayStation" => 12, "Atari Lynx" => 13,
        "Neo Geo Pocket" | "Neo Geo Pocket Color" => 14, "Game Gear" => 15, "GameCube" => 16, "Atari Jaguar" => 17, "Nintendo DS" => 18,
        "Wii" => 19, "Wii U" => 20, "PlayStation 2" => 21, "Xbox" => 22, "Atari 2600" => 25, "DOS" => 26, "Arcade" => 27, "Virtual Boy" => 28,
        "MSX" => 29, "Commodore 64" => 30, "SG-1000" => 33, "Amiga" => 35, "Atari ST" => 36, "Amstrad CPC" => 37, "Saturn" => 39,
        "Dreamcast" => 40, "PlayStation Portable" => 41, "3DO" => 43, "ColecoVision" => 44, "Intellivision" => 45, "Vectrex" => 46,
        "Atari 5200" => 50, "Atari 7800" => 51, "WonderSwan" | "WonderSwan Color" => 53, "Neo Geo CD" => 56, "ZX Spectrum" => 59,
        "Nintendo 3DS" => 62, "Famicom Disk System" => 81,
        _ => return None,
    })
}

fn key(app: &App) -> Option<String> { Some(app.settings.read().ra_key.clone()).filter(|k| !k.is_empty()) }

async fn call(app: &App, endpoint: &str, args: &[(&str, String)]) -> anyhow::Result<Value> {
    let k = key(app).ok_or_else(|| anyhow::anyhow!("no RetroAchievements key"))?;
    let mut q: Vec<(&str, String)> = vec![("y", k)];
    q.extend(args.iter().cloned());
    let r = app.providers().http.get(format!("{API}{endpoint}")).query(&q).timeout(Duration::from_secs(60)).send().await?;
    if r.status() == StatusCode::UNAUTHORIZED || r.status() == StatusCode::FORBIDDEN { anyhow::bail!("RetroAchievements didn't accept the web API key"); }
    Ok(r.error_for_status()?.json().await?)
}

/// Titles compared loosely: case, accents, punctuation and a leading or trailing "The" don't matter.
pub fn loose(t: &str) -> String {
    let t: String = t.chars().map(|c| match c { 'é' | 'è' | 'ê' | 'É' => 'e', 'á' | 'à' | 'â' => 'a', 'ö' | 'ó' => 'o', 'ü' | 'ú' => 'u', 'í' => 'i', 'ñ' => 'n', _ => c }).collect();
    let t = t.to_lowercase().replace('&', " and ");
    let words: Vec<String> = t.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty() && *w != "the").map(String::from).collect();
    words.join(" ")
}

/// Fetches a system's list of games with achievements, with the checksums of the files each accepts.
async fn fetch_list(app: &App, console: u32) -> anyhow::Result<usize> {
    let v = call(app, "API_GetGameList.php", &[("i", console.to_string()), ("h", "1".into()), ("f", "1".into())]).await?;
    let list = v.as_array().cloned().unwrap_or_default();
    let mut db = app.db.get();
    let tx = db.transaction()?;
    tx.execute("DELETE FROM ra_hashes WHERE game IN (SELECT id FROM ra_games WHERE console=?)", [console])?;
    tx.execute("DELETE FROM ra_games WHERE console=?", [console])?;
    for g in &list {
        let Some(id) = g["ID"].as_i64() else { continue };
        tx.execute("INSERT OR REPLACE INTO ra_games VALUES(?,?,?,?,?,?)", params![id, console, g["Title"].as_str().unwrap_or(""), g["NumAchievements"].as_i64().unwrap_or(0), g["Points"].as_i64().unwrap_or(0), g["ImageIcon"].as_str().unwrap_or("")])?;
        for h in g["Hashes"].as_array().into_iter().flatten().filter_map(|h| h.as_str()) { tx.execute("INSERT OR REPLACE INTO ra_hashes VALUES(?,?)", params![h.to_lowercase(), id])?; }
    }
    tx.execute("INSERT INTO ra_lists VALUES(?,?) ON CONFLICT(console) DO UPDATE SET fetched_at=excluded.fetched_at", params![console, now()])?;
    // Games on this system are looked up again against the new list.
    tx.execute("DELETE FROM game_ra WHERE ra_id IS NULL", [])?;
    tx.commit()?;
    Ok(list.len())
}

/// Finds a game in its system's list: by the checksums of its files, or by title.
pub fn find(db: &Connection, game: i64) -> Res<Option<(i64, &'static str)>> {
    let (title, platform): (String, String) = db.query_row("SELECT title,platform FROM games WHERE id=?", [game], |r| Ok((r.get(0)?, r.get(1)?)))?;
    let Some(c) = console(&platform) else { return Ok(None) };
    let by_hash: Option<i64> = db.query_row("SELECT r.game FROM file_hashes h JOIN versions v ON v.id=h.version_id JOIN ra_hashes r ON r.md5=h.ra_md5 JOIN ra_games g ON g.id=r.game AND g.console=? WHERE v.game_id=? LIMIT 1", params![c, game], |r| r.get(0)).optional()?;
    if let Some(id) = by_hash { return Ok(Some((id, "hash"))); }
    let want = loose(&title);
    if want.is_empty() { return Ok(None); }
    let mut q = db.prepare_cached("SELECT id,title FROM ra_games WHERE console=? AND title NOT LIKE '~%'")?;
    let hit = q.query_map([c], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?.flatten().find(|(_, t)| loose(t) == want || loose(t.split(" | ").next().unwrap_or(t)) == want);
    Ok(hit.map(|h| (h.0, "title")))
}

/// Background work: keeps the system lists fresh and links games to them.
pub async fn run(app: App) {
    loop {
        if key(&app).is_none() { tokio::time::sleep(Duration::from_secs(120)).await; continue; }
        let consoles: Vec<u32> = app.db.get().prepare("SELECT DISTINCT platform FROM games WHERE status='active'").and_then(|mut q| q.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()).unwrap_or_default()
            .iter().filter_map(|p| console(p)).collect::<std::collections::BTreeSet<_>>().into_iter().collect();
        for c in consoles {
            let fresh: bool = app.db.get().query_row("SELECT fetched_at>? FROM ra_lists WHERE console=?", params![now() - LIST_AGE, c], |r| r.get(0)).optional().ok().flatten().unwrap_or(false);
            if !fresh { match fetch_list(&app, c).await { Ok(n) => tracing::info!("RetroAchievements: {n} games for system {c}"), Err(e) => { tracing::warn!("RetroAchievements list for system {c}: {e:#}"); break; } } }
        }
        let todo: Vec<i64> = app.db.get().prepare("SELECT g.id FROM games g LEFT JOIN game_ra r ON r.game_id=g.id WHERE g.status='active' AND (r.game_id IS NULL OR r.checked_at<?) LIMIT 500")
            .and_then(|mut q| q.query_map([now() - LIST_AGE], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()).unwrap_or_default();
        for g in &todo {
            let db = app.db.get();
            if let Ok(hit) = find(&db, *g) { let _ = db.execute("INSERT OR REPLACE INTO game_ra VALUES(?,?,?,?)", params![g, hit.map(|h| h.0), hit.map_or("none", |h| h.1), now()]); }
        }
        tokio::time::sleep(Duration::from_secs(if todo.len() == 500 { 1 } else { 600 })).await;
    }
}

/// The short version for a listing: how many achievements, and how it was found.
pub fn summary(db: &Connection, game: i64) -> Value {
    db.query_row("SELECT g.id,g.achievements,g.points,r.how FROM game_ra r JOIN ra_games g ON g.id=r.ra_id WHERE r.game_id=?", [game], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "achievements": r.get::<_, i64>(1)?, "points": r.get::<_, i64>(2)?, "how": r.get::<_, String>(3)?})))
        .optional().ok().flatten().unwrap_or(Value::Null)
}

/// Asks RetroAchievements, remembering the answer for a while.
async fn cached(app: &App, k: &str, age: i64, endpoint: &str, args: &[(&str, String)]) -> anyhow::Result<Value> {
    if let Some(b) = app.db.get().query_row("SELECT body FROM ra_cache WHERE key=? AND at>?", params![k, now() - age], |r| r.get::<_, String>(0)).optional()? { return Ok(serde_json::from_str(&b)?); }
    let v = call(app, endpoint, args).await?;
    app.db.get().execute("INSERT OR REPLACE INTO ra_cache VALUES(?,?,?)", params![k, v.to_string(), now()])?;
    Ok(v)
}

fn media(p: &str) -> String { format!("/api/v1/ra/media/{}", p.trim_start_matches('/')) }

pub async fn achievements(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let (ra, ra_user) = {
        let db = app.db.get();
        visible(&db, &u, id)?;
        let ra: Option<i64> = db.query_row("SELECT ra_id FROM game_ra WHERE game_id=?", [id], |r| r.get(0)).optional()?.flatten();
        let name: Option<String> = db.query_row("SELECT ra_user FROM users WHERE id=?", [u.id], |r| r.get(0))?;
        (ra, name)
    };
    if key(&app).is_none() { return Ok(Json(json!({"enabled": false}))); }
    let Some(ra) = ra else { return Ok(Json(json!({"enabled": true, "game": null, "username": ra_user}))) };
    let v = match &ra_user {
        Some(n) => cached(&app, &format!("p:{}:{ra}", n.to_lowercase()), 300, "API_GetGameInfoAndUserProgress.php", &[("g", ra.to_string()), ("u", n.clone())]).await,
        None => cached(&app, &format!("g:{ra}"), 86400, "API_GetGameExtended.php", &[("i", ra.to_string())]).await,
    }.map_err(|e| AppError::new(StatusCode::BAD_GATEWAY, "upstream", format!("RetroAchievements didn't answer: {e:#}")))?;
    let players = v["NumDistinctPlayers"].as_f64().filter(|n| *n > 0.0);
    let mut list: Vec<Value> = v["Achievements"].as_object().map(|o| o.values().cloned().collect()).unwrap_or_default();
    list.sort_by_key(|a| (a["DisplayOrder"].as_i64().unwrap_or(0), a["ID"].as_i64().unwrap_or(0)));
    let earned = |a: &Value, k: &str| a[k].as_str().filter(|s| !s.is_empty()).map(String::from);
    let items: Vec<Value> = list.iter().map(|a| {
        let b = a["BadgeName"].as_str().unwrap_or("00000");
        json!({"id": a["ID"], "title": a["Title"], "description": a["Description"], "points": a["Points"], "type": a["type"],
            "badge": media(&format!("Badge/{b}.png")), "locked": media(&format!("Badge/{b}_lock.png")),
            "earned": earned(a, "DateEarned"), "hardcore": earned(a, "DateEarnedHardcore"),
            "rarity": players.map(|p| (a["NumAwarded"].as_f64().unwrap_or(0.0) / p * 1000.0).round() / 10.0)})
    }).collect();
    let points: i64 = list.iter().map(|a| a["Points"].as_i64().unwrap_or(0)).sum();
    let user = ra_user.as_ref().map(|n| {
        let got: Vec<&Value> = items.iter().filter(|a| !a["earned"].is_null()).collect();
        json!({"username": n, "earned": got.len(), "hardcore": items.iter().filter(|a| !a["hardcore"].is_null()).count(),
            "points": got.iter().map(|a| a["points"].as_i64().unwrap_or(0)).sum::<i64>()})
    });
    Ok(Json(json!({"enabled": true, "game": {"id": ra, "title": v["Title"], "console": v["ConsoleName"], "icon": v["ImageIcon"].as_str().map(media), "total": items.len(), "points": points,
        "players": v["NumDistinctPlayers"], "url": format!("https://retroachievements.org/game/{ra}")}, "achievements": items, "user": user, "username": ra_user})))
}

#[derive(Deserialize)]
pub struct Name { username: String }

/// Saves this person's RetroAchievements username, after checking that the account exists.
pub async fn set_user(State(app): State<App>, u: User, J(b): J<Name>) -> Res<Json<Value>> {
    let n = b.username.trim();
    if n.is_empty() {
        app.db.get().execute("UPDATE users SET ra_user=NULL WHERE id=?", [u.id])?;
        return Ok(Json(json!({"username": null})));
    }
    if n.len() > 40 || !n.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '-') { return Err(AppError::bad("RetroAchievements usernames are letters, numbers, - and _.")); }
    let mut name = n.to_string();
    let mut profile = Value::Null;
    if key(&app).is_some() {
        let v = call(&app, "API_GetUserProfile.php", &[("u", n.to_string())]).await.map_err(|e| AppError::new(StatusCode::BAD_GATEWAY, "upstream", format!("RetroAchievements didn't answer: {e:#}")))?;
        let Some(real) = v["User"].as_str().filter(|s| !s.is_empty()) else { return Err(AppError::bad(format!("RetroAchievements has no account named {n}."))) };
        name = real.to_string();
        profile = json!({"points": v["TotalPoints"], "picture": v["UserPic"].as_str().map(media), "motto": v["Motto"]});
    }
    app.db.get().execute("UPDATE users SET ra_user=? WHERE id=?", params![name, u.id])?;
    Ok(Json(json!({"username": name, "profile": profile})))
}

/// Badges and game pictures, through the server, so the apps never contact other sites themselves.
pub async fn media_proxy(State(app): State<App>, _u: User, Path(path): Path<String>) -> Res<Response> {
    let ok = (path.starts_with("Badge/") || path.starts_with("Images/") || path.starts_with("UserPic/")) && !path.contains("..") && path.len() < 120
        && path.chars().all(|c| c.is_ascii_alphanumeric() || "/_.-".contains(c));
    if !ok { return Err(AppError::not_found("That picture")); }
    let r = app.providers().http.get(format!("{MEDIA}{path}")).timeout(Duration::from_secs(30)).send().await.map_err(|e| AppError::new(StatusCode::BAD_GATEWAY, "upstream", e.to_string()))?;
    if !r.status().is_success() { return Err(AppError::not_found("That picture")); }
    let ty = r.headers().get(header::CONTENT_TYPE).cloned().unwrap_or(header::HeaderValue::from_static("image/png"));
    if !ty.to_str().unwrap_or("").starts_with("image/") { return Err(AppError::not_found("That picture")); }
    Ok(Response::builder().header(header::CONTENT_TYPE, ty).header(header::CACHE_CONTROL, "public, max-age=2592000").body(Body::from_stream(r.bytes_stream())).unwrap().into_response())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn loose_titles() {
        assert_eq!(loose("The Legend of Zelda: A Link to the Past"), loose("Legend of Zelda, The: A Link to the Past"));
        assert_eq!(loose("Pokémon FireRed Version"), "pokemon firered version");
        assert_eq!(loose("Mario & Luigi"), loose("Mario and Luigi"));
        assert_eq!(console("Game Boy Advance"), Some(5));
        assert_eq!(console("PC (Windows)"), None);
    }
}
