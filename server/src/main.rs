// The ring provider keeps the image small and builds on ARM without extra tools.
#![allow(deprecated)]

mod admin;
mod apidoc;
mod art;
mod auth;
mod db;
mod downloads;
mod error;
mod files;
mod games;
mod library;
mod meta;
mod ra;
mod recommend;
mod verify;
mod tls;
mod saves;
mod uploads;

use axum::{
    extract::{DefaultBodyLimit, State},
    http::{header, HeaderName, HeaderValue, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{delete, get, patch, post, put},
    Json, Router,
};
use parking_lot::{Mutex, RwLock};
use serde_json::{json, Value};
use std::{collections::HashSet, net::SocketAddr, ops::Deref, path::PathBuf, sync::Arc, time::Duration};
use tower_http::{compression::CompressionLayer, set_header::SetResponseHeaderLayer};

#[derive(Clone)]
pub struct Config { pub data: PathBuf, pub library: PathBuf, pub port: u16, pub tls: bool, pub secure_cookie: bool }

#[derive(Clone, Default)]
pub struct Settings { pub server_name: String, pub edit_policy: String, pub client_repo: String, pub igdb_client_id: String, pub igdb_client_secret: String, pub steamgriddb_key: String, pub rawg_key: String, pub ra_key: String }

impl Settings {
    pub fn load(db: &db::Db) -> Self {
        // A setting saved on the page wins over the environment variable.
        let g = |k: &str, d: &str| db.setting(k).or_else(|| env(&k.to_uppercase())).unwrap_or_else(|| d.into());
        Self { server_name: g("server_name", "Alexandarr"), edit_policy: g("edit_policy", "everyone"), client_repo: g("client_repo", "https://github.com/FrameEnder/Alexandarr"),
            igdb_client_id: g("igdb_client_id", ""), igdb_client_secret: g("igdb_client_secret", ""), steamgriddb_key: g("steamgriddb_key", ""), rawg_key: g("rawg_key", ""), ra_key: g("ra_key", "") }
    }
}

pub struct Inner {
    pub cfg: Config,
    pub db: db::Db,
    pub settings: RwLock<Settings>,
    pub limiter: auth::Limiter,
    pub setup_code: String,
    pub dummy_hash: String,
    pub fingerprint: String,
    pub checked_uploads: Mutex<HashSet<String>>,
    pub finishing: Mutex<HashSet<String>>,
    pub recheck: tokio::sync::Mutex<()>,
    pub resize: tokio::sync::Semaphore,
    providers: meta::providers::Providers,
    meta_tx: tokio::sync::mpsc::UnboundedSender<i64>,
}

#[derive(Clone)]
pub struct App(Arc<Inner>);
impl Deref for App { type Target = Inner; fn deref(&self) -> &Inner { &self.0 } }

impl Inner {
    pub fn needs_setup(&self) -> bool { self.db.get().query_row("SELECT NOT EXISTS(SELECT 1 FROM users)", [], |r| r.get(0)).unwrap_or(false) }
    pub fn queue_meta(&self, id: i64) { let _ = self.meta_tx.send(id); }
    pub fn requeue(&self, states: &[&str]) {
        let ids: Vec<i64> = {
            let db = self.db.get();
            let q = format!("SELECT id FROM games WHERE meta_state IN ({}) ORDER BY id", states.iter().map(|s| format!("'{s}'")).collect::<Vec<_>>().join(","));
            let Ok(mut q) = db.prepare(&q) else { return };
            let r = q.query_map([], |r| r.get(0)).map(|r| r.flatten().collect()).unwrap_or_default();
            r
        };
        for i in ids { self.queue_meta(i); }
    }
    pub fn providers(&self) -> meta::providers::Providers {
        let s = self.settings.read();
        let mut p = self.providers.clone();
        let some = |v: &String| (!v.is_empty()).then(|| v.clone());
        p.igdb = some(&s.igdb_client_id).zip(some(&s.igdb_client_secret));
        p.sgdb = some(&s.steamgriddb_key);
        p.rawg = some(&s.rawg_key);
        p
    }
}

fn env(k: &str) -> Option<String> { std::env::var(format!("ALEXANDARR_{k}")).ok().map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) }

#[derive(rust_embed::RustEmbed)]
#[folder = "../ui/dist"]
#[allow_missing = true]
struct Ui;

async fn ui(uri: Uri) -> Response {
    let p = uri.path().trim_start_matches('/');
    if p.starts_with("api/") { return error::AppError::not_found("That address").into_response(); }
    let (name, file) = match Ui::get(p).filter(|_| !p.is_empty()) { Some(f) => (p, f), None => match Ui::get("index.html") { Some(f) => ("index.html", f), None => return (StatusCode::NOT_FOUND, "The web interface is not part of this build.").into_response() } };
    let cache = if name.starts_with("assets/") { "public, max-age=31536000, immutable" } else { "no-cache" };
    ([(header::CONTENT_TYPE, mime_guess::from_path(name).first_or_octet_stream().to_string()), (header::CACHE_CONTROL, cache.to_string())], file.data.into_owned()).into_response()
}

async fn server_info(State(app): State<App>) -> Json<Value> {
    let s = app.settings.read().clone();
    Json(json!({"app": "alexandarr", "api": 1, "name": s.server_name, "version": env!("CARGO_PKG_VERSION"), "setup_required": app.needs_setup(), "client_repo": s.client_repo, "edit_policy": s.edit_policy,
        "platforms": meta::names::platforms()}))
}

pub fn router(app: App) -> Router {
    let json_api = Router::new()
        .route("/server", get(server_info))
        .route("/openapi.json", get(|| async { Json(apidoc::openapi()) }))
        .route("/setup", post(auth::setup))
        .route("/auth/login", post(auth::login))
        .route("/auth/logout", post(auth::logout))
        .route("/me", get(auth::me))
        .route("/me/password", post(auth::change_password))
        .route("/me/retroachievements", put(ra::set_user))
        .route("/games/{id}/achievements", get(ra::achievements))
        .route("/admin/dumps", get(verify::status))
        .route("/admin/duplicates", get(admin::duplicates))
        .route("/admin/duplicates/clean", post(admin::clean_duplicates))
        .route("/admin/dumps/refresh", post(verify::refresh))
        .route("/me/keys", get(auth::my_keys).post(auth::create_key))
        .route("/me/keys/{id}", delete(auth::delete_key))
        .route("/home", get(games::home))
        .route("/games", get(games::list))
        .route("/games/suggest", get(games::suggest))
        .route("/games/random", get(games::random))
        .route("/games/{id}", get(games::get).patch(games::patch).delete(games::delete))
        .route("/games/{id}/related", get(recommend::related))
        .route("/games/{id}/marks/{kind}", put(library::set_mark).delete(library::clear_mark))
        .route("/recommendations", get(recommend::list))
        .route("/library", get(library::summary))
        .route("/library/games", get(library::games))
        .route("/library/fingerprints", get(library::fingerprints))
        .route("/library/{name}", get(library::section))
        .route("/collections", get(library::list_collections).post(library::create_collection))
        .route("/collections/{id}", get(library::get_collection).patch(library::rename_collection).delete(library::delete_collection))
        .route("/collections/{id}/games/{game}", put(library::add_to_collection).delete(library::remove_from_collection))
        .route("/shelves", get(library::list_shelves).post(library::create_shelf))
        .route("/shelves/order", post(library::order_shelves))
        .route("/shelves/{id}", get(library::get_shelf).patch(library::edit_shelf).delete(library::delete_shelf))
        .route("/shelves/{id}/games/{game}", put(library::add_to_shelf).delete(library::remove_from_shelf))
        .route("/games/{id}/history", get(games::history))
        .route("/games/{id}/history/{rev}/restore", post(games::revert))
        .route("/games/{id}/identify", get(games::candidates).post(games::identify))
        .route("/games/{id}/refresh", post(games::refresh))
        .route("/games/{id}/art", get(games::art_options).post(games::set_art))
        .route("/games/{id}/status", put(games::set_status))
        .route("/games/{id}/flags", post(admin::flag))
        .route("/uploads", get(uploads::list).post(uploads::create).layer(DefaultBodyLimit::max(512 << 20)))
        .route("/uploads/check", post(uploads::check).layer(DefaultBodyLimit::max(64 << 20)))
        .route("/uploads/{id}", get(uploads::get).delete(uploads::cancel))
        .route("/uploads/{id}/complete", post(uploads::complete))
        .route("/uploads/{id}/reuse", post(uploads::reuse).layer(DefaultBodyLimit::max(64 << 20)))
        .route("/saves", get(saves::list).post(saves::create))
        .route("/saves/plan", post(saves::plan))
        .route("/saves/{id}", get(saves::get).delete(saves::delete))
        .route("/saves/revisions/{rev}/files", get(saves::files))
        .route("/saves/revisions/{rev}/zip", get(saves::zip))
        .route("/saves/revisions/{rev}/restore", post(saves::restore))
        .route("/versions/{id}", delete(downloads::delete))
        .route("/versions/{id}/manifest", get(downloads::manifest))
        .route("/versions/{id}/verify", post(downloads::verify))
        .route("/flags", get(admin::flags))
        .route("/flags/{id}/resolve", post(admin::resolve))
        .route("/admin/users", get(admin::users).post(admin::create_user))
        .route("/admin/users/{id}", patch(admin::edit_user).delete(admin::delete_user))
        .route("/admin/users/{id}/keys", get(admin::user_keys).delete(admin::revoke_user_keys))
        .route("/admin/settings", get(admin::settings).patch(admin::set_settings))
        .route("/admin/providers/{name}/test", post(admin::test_provider))
        .route("/admin/stats", get(admin::stats))
        .route("/admin/audit", get(admin::audit))
        .layer(CompressionLayer::new());
    // Games barely compress, so bulk data skips the compressor.
    let bulk = Router::new()
        .route("/uploads/{id}/chunks", post(uploads::chunks).layer(DefaultBodyLimit::disable()))
        .route("/versions/{id}/chunks", post(downloads::chunks))
        .route("/versions/{id}/files/{index}", get(downloads::file))
        .route("/versions/{id}/archive.zip", get(downloads::archive))
        .route("/games/{id}/art/{kind}", put(games::upload_art).layer(DefaultBodyLimit::max(art::MAX_BYTES + 1024)))
        .route("/art/{hash}", get(art::get))
        .route("/trailers/steam/{*path}", get(library::steam_trailer))
        .route("/ra/media/{*path}", get(ra::media_proxy))
        .route("/saves/{id}/revisions", post(saves::push).layer(DefaultBodyLimit::max(saves::MAX_BYTES * 4 / 3 + (8 << 20))))
        .route("/admin/dumps/lists", post(verify::upload).layer(DefaultBodyLimit::max(200 << 20)))
        .route("/art-preview", get(art::remote));
    let h = |k: &'static str, v: &'static str| SetResponseHeaderLayer::if_not_present(HeaderName::from_static(k), HeaderValue::from_static(v));
    Router::new().nest("/api/v1", json_api.merge(bulk))
        .fallback_service(Router::new().fallback(ui).layer(CompressionLayer::new()))
        .layer(h("x-content-type-options", "nosniff")).layer(h("referrer-policy", "no-referrer")).layer(h("x-frame-options", "DENY"))
        .layer(h("content-security-policy", "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"))
        .with_state(app)
}

fn open(cfg: Config, fingerprint: String) -> anyhow::Result<(App, tokio::sync::mpsc::UnboundedReceiver<i64>)> {
    use argon2::password_hash::{rand_core::OsRng, PasswordHasher, SaltString};
    std::fs::create_dir_all(cfg.data.join("art"))?;
    std::fs::create_dir_all(cfg.library.join(".incoming"))?;
    let db = db::Db::open(&cfg.data.join("alexandarr.db"))?;
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    let dummy_hash = argon2::Argon2::default().hash_password(b"none", &SaltString::generate(&mut OsRng)).map_err(|e| anyhow::anyhow!("{e}"))?.to_string();
    let app = App(Arc::new(Inner { settings: RwLock::new(Settings::load(&db)), cfg, db, limiter: Default::default(), setup_code: auth::random_token(8).to_uppercase(), dummy_hash, fingerprint,
        checked_uploads: Default::default(), finishing: Default::default(), recheck: Default::default(), resize: tokio::sync::Semaphore::new(2), providers: meta::providers::Providers::new(meta::providers::http_client()), meta_tx: tx }));
    Ok((app, rx))
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    // Give transfer buffers back to the system as soon as they are free. A NAS has little memory.
    #[cfg(target_env = "gnu")]
    unsafe { libc::mallopt(libc::M_MMAP_THRESHOLD, 1 << 20); }
    tracing_subscriber::fmt().with_env_filter(tracing_subscriber::EnvFilter::try_from_env("ALEXANDARR_LOG").unwrap_or_else(|_| "info".into())).with_target(false).init();
    let _ = rustls::crypto::ring::default_provider().install_default();
    let cfg = Config {
        data: env("DATA").unwrap_or_else(|| "/data".into()).into(),
        library: env("LIBRARY").unwrap_or_else(|| "/library".into()).into(),
        port: env("PORT").map(|p| p.parse()).transpose()?.unwrap_or(7667),
        tls: env("TLS").is_none_or(|v| !["off", "false", "0", "no"].contains(&v.to_lowercase().as_str())),
        secure_cookie: env("SECURE_COOKIE").is_some_and(|v| ["on", "true", "1", "yes"].contains(&v.to_lowercase().as_str())),
    };
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        None => {}
        Some("healthcheck") => {
            let scheme = if cfg.tls { "https" } else { "http" };
            let c = reqwest::Client::builder().danger_accept_invalid_certs(true).no_proxy().timeout(Duration::from_secs(5)).build()?;
            c.get(format!("{scheme}://127.0.0.1:{}/api/v1/server", cfg.port)).send().await?.error_for_status()?;
            return Ok(());
        }
        Some("reset-password") if args.len() == 3 => {
            let db = db::Db::open(&cfg.data.join("alexandarr.db"))?;
            let h = auth::hash_password(args[2].clone()).await.map_err(|e| anyhow::anyhow!(e.message))?;
            let n = db.get().execute("UPDATE users SET password_hash=?, disabled=0 WHERE username=?", [&h, &args[1]])?;
            anyhow::ensure!(n == 1, "there is no account named {:?}", args[1]);
            println!("Password changed.");
            return Ok(());
        }
        _ => anyhow::bail!("usage: alexandarr [healthcheck | reset-password <username> <new password>]"),
    }

    let cert = if cfg.tls { Some(tls::load(&cfg.data, env("CERT"), env("KEY"), env("HOSTS"))?) } else { None };
    let (app, rx) = open(cfg.clone(), cert.as_ref().map(|c| c.fingerprint.clone()).unwrap_or_default())?;
    if app.needs_setup() {
        if let (Some(u), Some(p)) = (env("ADMIN_USER"), env("ADMIN_PASSWORD")) {
            let e = |e: error::AppError| anyhow::anyhow!("ALEXANDARR_ADMIN_USER/PASSWORD: {}", e.message);
            let name = auth::check_username(&u).map_err(e)?;
            let h = auth::hash_password(p).await.map_err(e)?;
            auth::create_user(&app, &name, &h, "admin", true).map_err(e)?;
            tracing::info!("Created the admin account {name}");
        } else {
            tracing::info!("First start. Open the web page and enter this setup code: {}", app.setup_code);
        }
    }
    uploads::sweep(&app);
    tokio::spawn(meta::worker(app.clone(), rx));
    app.requeue(&["pending", "error"]);
    tokio::spawn(meta::backfill_trailers(app.clone()));
    tokio::spawn(verify::run(app.clone()));
    tokio::spawn(art::warm(app.clone()));
    tokio::spawn(ra::run(app.clone()));
    let a = app.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(Duration::from_secs(6 * 3600)).await;
            uploads::sweep(&a);
            a.requeue(&["error"]);
        }
    });

    let addr = SocketAddr::from(([0, 0, 0, 0, 0, 0, 0, 0], cfg.port));
    let addr = if std::net::TcpListener::bind(addr).is_ok() { addr } else { SocketAddr::from(([0, 0, 0, 0], cfg.port)) };
    let handle = axum_server::Handle::new();
    let h = handle.clone();
    tokio::spawn(async move {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()).unwrap();
        tokio::select! { _ = term.recv() => {}, _ = tokio::signal::ctrl_c() => {} }
        tracing::info!("Stopping");
        h.graceful_shutdown(Some(Duration::from_secs(5)));
    });
    let service = router(app).into_make_service_with_connect_info::<SocketAddr>();
    tracing::info!("Alexandarr {} is listening on {}://0.0.0.0:{}", env!("CARGO_PKG_VERSION"), if cfg.tls { "https" } else { "http" }, cfg.port);
    match cert {
        Some(c) => {
            tracing::info!("Certificate fingerprint (SHA-256): {}", c.fingerprint);
            let mut s = axum_server::bind_rustls(addr, axum_server::tls_rustls::RustlsConfig::from_config(c.config)).handle(handle);
            // The default HTTP/2 window throttles browser uploads on fast networks.
            s.http_builder().http2().initial_stream_window_size(8 << 20).initial_connection_window_size(32 << 20);
            s.serve(service).await?;
        }
        None => axum_server::bind(addr).handle(handle).serve(service).await?,
    }
    Ok(())
}

#[cfg(test)]
mod tests;
