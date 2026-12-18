//! Flags, accounts, settings and the activity log.
use crate::{
    auth::{self, Role, User},
    db::now,
    error::{AppError, Res, J},
    games, App, Settings,
};
use axum::{
    extract::{Path, State},
    Json,
};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};

// ---- Flags ----

#[derive(Deserialize)]
pub struct NewFlag { reason: String, #[serde(default)] note: String }
pub const REASONS: &[&str] = &["not_owned", "malware", "broken", "wrong_listing", "duplicate", "inappropriate", "other"];

pub async fn flag(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<NewFlag>) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    if !REASONS.contains(&b.reason.as_str()) { return Err(AppError::bad(format!("reason must be one of {}.", REASONS.join(", ")))); }
    let db = app.db.get();
    let (title, up): (String, Option<i64>) = db.query_row("SELECT title,uploader_id FROM games WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.ok_or_else(|| AppError::not_found("That game"))?;
    if db.query_row("SELECT 1 FROM flags WHERE game_id=? AND reporter_id=? AND status='open'", [id, u.id], |_| Ok(())).optional()?.is_some() { return Err(AppError::conflict("You already have an open flag on this game.")); }
    let note: String = b.note.trim().chars().take(2000).collect();
    db.execute("INSERT INTO flags(game_id,game_title,uploader_id,reporter_id,reason,note,created_at) VALUES(?,?,?,?,?,?,?)", params![id, title, up, u.id, b.reason, note, now()])?;
    let fid = db.last_insert_rowid();
    drop(db);
    app.db.audit(u.who(), "flag", &format!("{title}: {}", b.reason));
    Ok(Json(json!({"id": fid})))
}

pub async fn flags(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Mod)?;
    let db = app.db.get();
    let v = db.prepare("SELECT f.id,f.game_id,f.game_title,f.reason,f.note,f.status,f.resolution,f.resolution_note,f.created_at,f.resolved_at,(SELECT username FROM users WHERE id=f.reporter_id),(SELECT username FROM users WHERE id=f.uploader_id),(SELECT username FROM users WHERE id=f.resolver_id),g.status,g.cover,g.header FROM flags f LEFT JOIN games g ON g.id=f.game_id ORDER BY f.status<>'open',f.id DESC LIMIT 500")?
        .query_map([], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "game_id": r.get::<_, Option<i64>>(1)?, "game_title": r.get::<_, String>(2)?, "reason": r.get::<_, String>(3)?, "note": r.get::<_, String>(4)?, "status": r.get::<_, String>(5)?,
            "resolution": r.get::<_, Option<String>>(6)?, "resolution_note": r.get::<_, Option<String>>(7)?, "created_at": r.get::<_, i64>(8)?, "resolved_at": r.get::<_, Option<i64>>(9)?, "reporter": r.get::<_, Option<String>>(10)?,
            "uploader": r.get::<_, Option<String>>(11)?, "resolver": r.get::<_, Option<String>>(12)?, "game_status": r.get::<_, Option<String>>(13)?, "cover": r.get::<_, Option<String>>(14)?.map(|h| format!("/api/v1/art/{h}"))})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(Value::Array(v)))
}

#[derive(Deserialize)]
pub struct Resolve { action: String, #[serde(default)] note: String, #[serde(default)] suspend_uploader: bool }

pub async fn resolve(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<Resolve>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    if !["dismiss", "hide", "delete"].contains(&b.action.as_str()) { return Err(AppError::bad("action must be dismiss, hide or delete.")); }
    let (game, title, up): (Option<i64>, String, Option<i64>) = app.db.get().query_row("SELECT game_id,game_title,uploader_id FROM flags WHERE id=? AND status='open'", [id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?))).optional()?.ok_or_else(|| AppError::not_found("That open flag"))?;
    if b.suspend_uploader {
        if up == Some(u.id) { return Err(AppError::bad("You can't suspend your own account.")); }
        if let Some(up) = up { guard_last_admin(&app, up)?; }
    }
    {
        let db = app.db.get();
        // Hiding or deleting settles every open flag on the game.
        let all = b.action != "dismiss" && game.is_some();
        db.execute("UPDATE flags SET status='resolved',resolution=?1,resolution_note=?2,resolver_id=?3,resolved_at=?4 WHERE status='open' AND (id=?5 OR (?6 AND game_id=?7))",
            params![b.action, b.note.trim(), u.id, now(), id, all, game])?;
        if b.suspend_uploader { if let Some(up) = up { db.execute("UPDATE users SET disabled=1 WHERE id=?", [up])?; } }
        if b.action == "hide" { if let Some(g) = game { db.execute("UPDATE games SET status='hidden' WHERE id=?", [g])?; } }
    }
    app.db.audit(u.who(), "resolve_flag", &format!("{title}: {}{}", b.action, if b.suspend_uploader { ", uploader suspended" } else { "" }));
    if let ("delete", Some(g)) = (b.action.as_str(), game) { games::remove(&app, &u, g)?; }
    Ok(Json(json!({"ok": true})))
}

// ---- Accounts ----

pub async fn users(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let db = app.db.get();
    let v = db.prepare("SELECT u.id,u.username,u.role,u.disabled,u.created_at,(SELECT MAX(last_used_at) FROM api_keys WHERE user_id=u.id),(SELECT COUNT(*) FROM api_keys WHERE user_id=u.id AND kind='key'),(SELECT COUNT(*) FROM versions WHERE uploader_id=u.id),(SELECT COALESCE(SUM(size),0) FROM versions WHERE uploader_id=u.id) FROM users u ORDER BY u.username")?
        .query_map([], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "username": r.get::<_, String>(1)?, "role": r.get::<_, String>(2)?, "disabled": r.get::<_, bool>(3)?, "created_at": r.get::<_, i64>(4)?,
            "last_seen_at": r.get::<_, Option<i64>>(5)?, "keys": r.get::<_, i64>(6)?, "uploads": r.get::<_, i64>(7)?, "uploaded_bytes": r.get::<_, i64>(8)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(Value::Array(v)))
}

#[derive(Deserialize)]
pub struct NewUser { username: String, password: String, role: String }

pub async fn create_user(State(app): State<App>, u: User, J(b): J<NewUser>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    Role::parse(&b.role).ok_or_else(|| AppError::bad("role must be admin, mod or user."))?;
    let name = auth::check_username(&b.username)?;
    let hash = auth::hash_password(b.password).await?;
    let id = auth::create_user(&app, &name, &hash, &b.role, false)?;
    let (_, key) = auth::issue_key(&app, id, "key", "First key", None)?;
    app.db.audit(u.who(), "create_user", &format!("{name} ({})", b.role));
    Ok(Json(json!({"id": id, "username": name, "role": b.role, "api_key": key})))
}

/// Refuses a change that would leave the server without a working admin.
fn guard_last_admin(app: &App, id: i64) -> Res<()> {
    let others: i64 = app.db.get().query_row("SELECT COUNT(*) FROM users WHERE role='admin' AND disabled=0 AND id<>?", [id], |r| r.get(0))?;
    if others == 0 { return Err(AppError::conflict("This is the only active admin. Make another admin first.")); }
    Ok(())
}

#[derive(Deserialize)]
pub struct EditUser { role: Option<String>, disabled: Option<bool>, password: Option<String> }

pub async fn edit_user(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<EditUser>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let (name, role): (String, String) = app.db.get().query_row("SELECT username,role FROM users WHERE id=?", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?.ok_or_else(|| AppError::not_found("That account"))?;
    if let Some(r) = &b.role { Role::parse(r).ok_or_else(|| AppError::bad("role must be admin, mod or user."))?; }
    if role == "admin" && (b.role.as_deref().is_some_and(|r| r != "admin") || b.disabled == Some(true)) { guard_last_admin(&app, id)?; }
    let hash = match b.password { Some(p) => Some(auth::hash_password(p).await?), None => None };
    let db = app.db.get();
    let mut did = vec![];
    if let Some(r) = b.role { db.execute("UPDATE users SET role=? WHERE id=?", params![r, id])?; did.push(format!("role {r}")); }
    if let Some(d) = b.disabled { db.execute("UPDATE users SET disabled=? WHERE id=?", params![d, id])?; did.push(if d { "suspended".into() } else { "restored".into() }); }
    if let Some(h) = hash {
        db.execute("UPDATE users SET password_hash=? WHERE id=?", params![h, id])?;
        db.execute("DELETE FROM api_keys WHERE user_id=? AND kind='session' AND id<>?", params![id, u.key_id])?;
        did.push("new password".into());
    }
    drop(db);
    app.db.audit(u.who(), "edit_user", &format!("{name}: {}", did.join(", ")));
    Ok(Json(json!({"ok": true})))
}

pub async fn delete_user(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    if id == u.id { return Err(AppError::bad("You can't delete your own account.")); }
    let name: String = app.db.get().query_row("SELECT username FROM users WHERE id=?", [id], |r| r.get(0)).optional()?.ok_or_else(|| AppError::not_found("That account"))?;
    guard_last_admin(&app, id)?;
    app.db.get().execute("DELETE FROM users WHERE id=?", [id])?;
    crate::uploads::sweep(&app);
    app.db.audit(u.who(), "delete_user", &name);
    Ok(Json(json!({"ok": true})))
}

pub async fn user_keys(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> { u.need(Role::Admin)?; Ok(Json(auth::list_keys(&app, id, u.key_id)?)) }

pub async fn revoke_user_keys(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let n = app.db.get().execute("DELETE FROM api_keys WHERE user_id=? AND id<>?", [id, u.key_id])?;
    app.db.audit(u.who(), "revoke_keys", &format!("Account {id}: {n} keys and sessions"));
    Ok(Json(json!({"revoked": n})))
}

// ---- Settings ----

pub async fn settings(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let s = app.settings.read().clone();
    // Keys are write-only: the page learns only whether one is set.
    Ok(Json(json!({"server_name": s.server_name, "edit_policy": s.edit_policy, "client_repo": s.client_repo,
        "igdb_client_id_set": !s.igdb_client_id.is_empty(), "igdb_client_secret_set": !s.igdb_client_secret.is_empty(), "steamgriddb_key_set": !s.steamgriddb_key.is_empty(), "rawg_key_set": !s.rawg_key.is_empty(), "ra_key_set": !s.ra_key.is_empty()})))
}

pub async fn set_settings(State(app): State<App>, u: User, J(b): J<serde_json::Map<String, Value>>) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    for (k, v) in &b {
        let v = v.as_str().ok_or_else(|| AppError::bad(format!("{k} must be text.")))?.trim();
        match k.as_str() {
            "server_name" if v.is_empty() || v.chars().count() > 60 => return Err(AppError::bad("The server name must be 1 to 60 characters.")),
            "edit_policy" if v != "everyone" && v != "uploader" => return Err(AppError::bad("edit_policy must be everyone or uploader.")),
            "client_repo" if !url::Url::parse(v).is_ok_and(|u| u.scheme().starts_with("http") && u.path_segments().is_some_and(|s| s.filter(|x| !x.is_empty()).count() >= 2)) => return Err(AppError::bad("Enter the repository's full address, such as https://github.com/owner/name.")),
            "server_name" | "edit_policy" | "client_repo" | "igdb_client_id" | "igdb_client_secret" | "steamgriddb_key" | "rawg_key" | "ra_key" => {}
            _ => return Err(AppError::bad(format!("{k} is not a setting."))),
        }
    }
    for (k, v) in &b { app.db.set_setting(k, v.as_str().unwrap().trim())?; }
    *app.settings.write() = Settings::load(&app.db);
    app.db.audit(u.who(), "settings", &format!("Changed {}", b.keys().cloned().collect::<Vec<_>>().join(", ")));
    // A new key may settle games that had no match.
    if b.keys().any(|k| k.contains("igdb") || k.contains("rawg")) { app.requeue(&["review", "unmatched", "error"]); }
    // A new RetroAchievements key fetches the lists again.
    if b.contains_key("ra_key") { let db = app.db.get(); db.execute_batch("DELETE FROM ra_lists; DELETE FROM game_ra; DELETE FROM ra_cache;")?; }
    settings(State(app), u).await
}

pub async fn test_provider(State(app): State<App>, u: User, Path(p): Path<String>) -> Res<Json<Value>> { u.need(Role::Admin)?; Ok(Json(app.providers().test(&p).await?)) }

pub async fn stats(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let disk = crate::files::free_space(&app.cfg.library);
    let db = app.db.get();
    let n = |q: &str| db.query_row(q, [], |r| r.get::<_, i64>(0));
    Ok(Json(json!({"version": env!("CARGO_PKG_VERSION"), "games": n("SELECT COUNT(*) FROM games")?, "hidden": n("SELECT COUNT(*) FROM games WHERE status='hidden'")?, "users": n("SELECT COUNT(*) FROM users")?,
        "bytes": n("SELECT COALESCE(SUM(size),0) FROM versions")?, "reused": n("SELECT COALESCE(SUM(reused),0) FROM versions")?,
        "saves": n("SELECT COALESCE(SUM(size),0) FROM save_revs")?, "downloads": n("SELECT COUNT(*) FROM downloads")?, "uploads_in_progress": n("SELECT COUNT(*) FROM uploads")?, "open_flags": n("SELECT COUNT(*) FROM flags WHERE status='open'")?,
        "needs_match": n("SELECT COUNT(*) FROM games WHERE meta_state IN('review','unmatched','error')")?, "disk_free": disk.map(|d| d.0), "disk_total": disk.map(|d| d.1), "tls": app.cfg.tls, "fingerprint": app.fingerprint})))
}

pub async fn audit(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let db = app.db.get();
    let v = db.prepare("SELECT username,action,detail,at FROM audit ORDER BY id DESC LIMIT 300")?.query_map([], |r| Ok(json!({"by": r.get::<_, String>(0)?, "action": r.get::<_, String>(1)?, "detail": r.get::<_, String>(2)?, "at": r.get::<_, i64>(3)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(Value::Array(v)))
}
