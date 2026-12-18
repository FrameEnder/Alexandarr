use crate::{
    db::now,
    error::{AppError, Res, J},
    App,
};
use argon2::{password_hash::{rand_core::OsRng, SaltString}, Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::{
    extract::{ConnectInfo, FromRequestParts, Path, State},
    http::{header, request::Parts, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use rand::Rng;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, net::SocketAddr};

pub const SESSION_DAYS: i64 = 30;

#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Role { User, Mod, Admin }

impl Role {
    pub fn parse(s: &str) -> Option<Self> {
        Some(match s { "admin" => Role::Admin, "mod" => Role::Mod, "user" => Role::User, _ => return None })
    }
}

#[derive(Clone, Debug)]
pub struct User {
    pub id: i64,
    pub name: String,
    pub role: Role,
    pub key_id: i64,
    /// True when the request used a password session and not an API key.
    pub session: bool,
}

impl User {
    pub fn need(&self, role: Role) -> Res<()> {
        if self.role >= role { return Ok(()); }
        Err(AppError::forbidden(if role == Role::Admin { "Only an admin can do this." } else { "Only a moderator or admin can do this." }))
    }
    pub fn who(&self) -> Option<(i64, &str)> { Some((self.id, &self.name)) }
}

pub fn sha256_hex(b: &[u8]) -> String { hex(ring::digest::digest(&ring::digest::SHA256, b).as_ref()) }
pub fn hex(b: &[u8]) -> String { b.iter().map(|x| format!("{x:02x}")).collect() }

pub fn random_token(n: usize) -> String {
    const A: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    let mut r = rand::rng();
    (0..n).map(|_| A[r.random_range(0..A.len())] as char).collect()
}

pub async fn hash_password(p: String) -> Res<String> {
    check_password(&p)?;
    Ok(tokio::task::spawn_blocking(move || {
        Argon2::default().hash_password(p.as_bytes(), &SaltString::generate(&mut OsRng)).map(|h| h.to_string())
    }).await?.map_err(|e| anyhow::anyhow!("hash: {e}"))?)
}

fn check_password(p: &str) -> Res<()> {
    if p.chars().count() < 8 { return Err(AppError::bad("Use a password of at least 8 characters.")); }
    if p.len() > 512 { return Err(AppError::bad("That password is too long.")); }
    Ok(())
}

async fn verify(p: String, h: String) -> Res<bool> {
    Ok(tokio::task::spawn_blocking(move || {
        PasswordHash::new(&h).map(|h| Argon2::default().verify_password(p.as_bytes(), &h).is_ok()).unwrap_or(false)
    }).await?)
}

pub fn check_username(u: &str) -> Res<String> {
    let u = u.trim();
    let ok = (2..=32).contains(&u.chars().count()) && u.chars().all(|c| c.is_alphanumeric() || "._-".contains(c));
    if !ok { return Err(AppError::bad("Usernames are 2 to 32 letters, digits, dots, dashes or underscores.")); }
    Ok(u.to_string())
}

/// Creates a key and returns (row id, the secret). Only its hash is stored.
pub fn issue_key(app: &App, user_id: i64, kind: &str, name: &str, expires: Option<i64>) -> Res<(i64, String)> {
    let secret = format!("{}{}", if kind == "key" { "alx_" } else { "ses_" }, random_token(40));
    let db = app.db.get();
    db.execute(
        "INSERT INTO api_keys(user_id,kind,name,prefix,hash,created_at,expires_at) VALUES(?,?,?,?,?,?,?)",
        params![user_id, kind, name, &secret[..10], sha256_hex(secret.as_bytes()), now(), expires],
    )?;
    Ok((db.last_insert_rowid(), secret))
}

fn cookie(h: &HeaderMap, name: &str) -> Option<String> {
    h.get_all(header::COOKIE).iter().filter_map(|v| v.to_str().ok()).flat_map(|v| v.split(';'))
        .filter_map(|p| p.trim().split_once('=')).find(|(k, _)| *k == name).map(|(_, v)| v.to_string())
}

impl FromRequestParts<App> for User {
    type Rejection = AppError;
    async fn from_request_parts(p: &mut Parts, app: &App) -> Result<Self, AppError> {
        let bearer = p.headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer "))
            .or_else(|| p.headers.get("x-api-key").and_then(|v| v.to_str().ok())).map(|s| s.trim().to_string());
        let token = match bearer {
            Some(t) => t,
            None => {
                let t = cookie(&p.headers, "alx_session").ok_or_else(AppError::unauthorized)?;
                // Other sites cannot set this header, so a cookie alone never authorizes a change.
                if p.method != Method::GET && p.method != Method::HEAD && !p.headers.contains_key("x-alexandarr") {
                    return Err(AppError::forbidden("Requests signed in by cookie need the X-Alexandarr header."));
                }
                t
            }
        };
        let hash = sha256_hex(token.as_bytes());
        let db = app.db.get();
        let row = db.prepare_cached(
            "SELECT u.id,u.username,u.role,u.disabled,k.id,k.kind,k.expires_at,k.last_used_at FROM api_keys k JOIN users u ON u.id=k.user_id WHERE k.hash=?",
        )?.query_row([hash], |r| Ok((
            User { id: r.get(0)?, name: r.get(1)?, role: Role::parse(&r.get::<_, String>(2)?).unwrap_or(Role::User), key_id: r.get(4)?, session: r.get::<_, String>(5)? == "session" },
            r.get::<_, bool>(3)?, r.get::<_, Option<i64>>(6)?, r.get::<_, Option<i64>>(7)?,
        ))).optional()?;
        let (user, disabled, expires, used) = row.ok_or_else(AppError::unauthorized)?;
        if expires.is_some_and(|e| e < now()) { return Err(AppError::unauthorized()); }
        if disabled { return Err(AppError::forbidden("This account is suspended. Ask an admin.")); }
        if used.is_none_or(|u| u < now() - 60) {
            db.execute("UPDATE api_keys SET last_used_at=? WHERE id=?", params![now(), user.key_id])?;
        }
        Ok(user)
    }
}

/// Counts failed sign-ins per address and username.
#[derive(Default)]
pub struct Limiter(parking_lot::Mutex<HashMap<String, (u32, i64)>>);

impl Limiter {
    const WINDOW: i64 = 15 * 60;
    pub fn check(&self, k: &str, max: u32) -> Res<()> {
        let mut m = self.0.lock();
        m.retain(|_, v| v.1 > now() - Self::WINDOW);
        if m.get(k).is_some_and(|v| v.0 >= max) {
            return Err(AppError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "Too many attempts. Try again in 15 minutes."));
        }
        Ok(())
    }
    pub fn fail(&self, k: &str) {
        let mut m = self.0.lock();
        let e = m.entry(k.to_string()).or_insert((0, now()));
        e.0 += 1;
        e.1 = now();
    }
    pub fn clear(&self, k: &str) { self.0.lock().remove(k); }
}

#[derive(Deserialize)]
pub struct Login {
    username: String,
    password: String,
    /// "session" (default, for the web page) or "key" (returns a long-lived API key for an app).
    #[serde(default)]
    want: String,
    #[serde(default)]
    device: String,
}

fn session_response(app: &App, token: &str, body: Value) -> Response {
    let secure = if app.cfg.tls || app.cfg.secure_cookie { "; Secure" } else { "" };
    let c = format!("alx_session={token}; Path=/; HttpOnly; SameSite=Strict; Max-Age={}{secure}", SESSION_DAYS * 86400);
    ([(header::SET_COOKIE, c)], Json(body)).into_response()
}

pub async fn login(State(app): State<App>, ConnectInfo(ip): ConnectInfo<SocketAddr>, J(b): J<Login>) -> Res<Response> {
    let by_ip = format!("ip:{}", ip.ip());
    let by_user = format!("{}|{}", ip.ip(), b.username.to_lowercase());
    app.limiter.check(&by_ip, 40)?;
    app.limiter.check(&by_user, 8)?;
    let row = app.db.get().query_row(
        "SELECT id,username,role,password_hash,disabled FROM users WHERE username=?", [b.username.trim()],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?, r.get::<_, bool>(4)?)),
    ).optional()?;
    // Verify against a dummy hash when the user is unknown, so timing does not reveal usernames.
    let hash = row.as_ref().map_or_else(|| app.dummy_hash.clone(), |r| r.3.clone());
    let ok = verify(b.password, hash).await?;
    let Some((id, name, role, _, disabled)) = row.filter(|_| ok) else {
        app.limiter.fail(&by_ip);
        app.limiter.fail(&by_user);
        return Err(AppError::new(StatusCode::UNAUTHORIZED, "bad_login", "That username and password don't match."));
    };
    app.limiter.clear(&by_user);
    if disabled { return Err(AppError::forbidden("This account is suspended. Ask an admin.")); }
    let user = json!({"id": id, "username": name, "role": role});
    if b.want == "key" {
        let device: String = b.device.trim().chars().take(60).collect();
        let (_, key) = issue_key(&app, id, "key", if device.is_empty() { "Alexandarr app" } else { &device }, None)?;
        return Ok(Json(json!({"user": user, "api_key": key})).into_response());
    }
    let (_, token) = issue_key(&app, id, "session", "Web session", Some(now() + SESSION_DAYS * 86400))?;
    app.db.get().execute("DELETE FROM api_keys WHERE expires_at < ?", [now()])?;
    Ok(session_response(&app, &token, json!({"user": user})))
}

#[derive(Deserialize)]
pub struct Setup { code: String, username: String, password: String }

pub async fn setup(State(app): State<App>, ConnectInfo(ip): ConnectInfo<SocketAddr>, J(b): J<Setup>) -> Res<Response> {
    let k = format!("setup:{}", ip.ip());
    app.limiter.check(&k, 10)?;
    if !app.needs_setup() { return Err(AppError::conflict("This server already has an admin.")); }
    if b.code.trim() != app.setup_code {
        app.limiter.fail(&k);
        return Err(AppError::forbidden("That setup code is wrong. It is printed in the server's log."));
    }
    let name = check_username(&b.username)?;
    let hash = hash_password(b.password).await?;
    let id = create_user(&app, &name, &hash, "admin", true)?;
    app.db.audit(Some((id, &name)), "setup", "Created the first admin");
    let (_, token) = issue_key(&app, id, "session", "Web session", Some(now() + SESSION_DAYS * 86400))?;
    Ok(session_response(&app, &token, json!({"user": {"id": id, "username": name, "role": "admin"}})))
}

pub fn create_user(app: &App, name: &str, hash: &str, role: &str, only_if_empty: bool) -> Res<i64> {
    let db = app.db.get();
    let n = db.execute(
        "INSERT INTO users(username,password_hash,role,created_at) SELECT ?1,?2,?3,?4 WHERE ?5=0 OR NOT EXISTS(SELECT 1 FROM users)",
        params![name, hash, role, now(), only_if_empty],
    ).map_err(|e| match e.sqlite_error_code() {
        Some(rusqlite::ErrorCode::ConstraintViolation) => AppError::conflict("That username is taken."),
        _ => e.into(),
    })?;
    if n == 0 { return Err(AppError::conflict("This server already has an admin.")); }
    Ok(db.last_insert_rowid())
}

pub async fn logout(State(app): State<App>, u: User) -> Res<Response> {
    app.db.get().execute("DELETE FROM api_keys WHERE id=?", [u.key_id])?;
    Ok(([(header::SET_COOKIE, "alx_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0")], Json(json!({"ok": true}))).into_response())
}

pub async fn me(State(app): State<App>, u: User) -> Res<Json<Value>> {
    let db = app.db.get();
    let (role, created, ra): (String, i64, Option<String>) = db.query_row("SELECT role,created_at,ra_user FROM users WHERE id=?", [u.id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
    Ok(Json(json!({"id": u.id, "username": u.name, "role": role, "created_at": created, "session": u.session, "ra_user": ra, "ra_enabled": !app.settings.read().ra_key.is_empty()})))
}

#[derive(Deserialize)]
pub struct ChangePassword { current_password: String, new_password: String }

pub async fn change_password(State(app): State<App>, u: User, J(b): J<ChangePassword>) -> Res<Json<Value>> {
    let k = format!("pw:{}", u.id);
    app.limiter.check(&k, 8)?;
    let h: String = app.db.get().query_row("SELECT password_hash FROM users WHERE id=?", [u.id], |r| r.get(0))?;
    if !verify(b.current_password, h).await? {
        app.limiter.fail(&k);
        return Err(AppError::bad("Your current password is wrong."));
    }
    let h = hash_password(b.new_password).await?;
    let db = app.db.get();
    db.execute("UPDATE users SET password_hash=? WHERE id=?", params![h, u.id])?;
    // Other web sessions end; API keys stay until they are revoked.
    db.execute("DELETE FROM api_keys WHERE user_id=? AND kind='session' AND id<>?", params![u.id, u.key_id])?;
    Ok(Json(json!({"ok": true})))
}

pub fn list_keys(app: &App, user_id: i64, current: i64) -> Res<Value> {
    let db = app.db.get();
    let mut q = db.prepare_cached("SELECT id,name,prefix,created_at,last_used_at FROM api_keys WHERE user_id=? AND kind='key' ORDER BY id DESC")?;
    let rows = q.query_map([user_id], |r| {
        let id: i64 = r.get(0)?;
        Ok(json!({"id": id, "name": r.get::<_, String>(1)?, "prefix": r.get::<_, String>(2)?, "created_at": r.get::<_, i64>(3)?,
            "last_used_at": r.get::<_, Option<i64>>(4)?, "current": id == current}))
    })?.collect::<Result<Vec<_>, _>>()?;
    Ok(Value::Array(rows))
}

pub async fn my_keys(State(app): State<App>, u: User) -> Res<Json<Value>> { Ok(Json(list_keys(&app, u.id, u.key_id)?)) }

#[derive(Deserialize)]
pub struct NewKey { name: String }

pub async fn create_key(State(app): State<App>, u: User, J(b): J<NewKey>) -> Res<Json<Value>> {
    let name: String = b.name.trim().chars().take(60).collect();
    if name.is_empty() { return Err(AppError::bad("Give the key a name, such as the device it is for.")); }
    let (id, key) = issue_key(&app, u.id, "key", &name, None)?;
    Ok(Json(json!({"id": id, "name": name, "api_key": key})))
}

pub async fn delete_key(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let n = app.db.get().execute("DELETE FROM api_keys WHERE id=? AND user_id=? AND kind='key'", params![id, u.id])?;
    if n == 0 { return Err(AppError::not_found("That key")); }
    Ok(Json(json!({"ok": true})))
}
