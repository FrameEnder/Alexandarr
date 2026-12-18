use crate::{
    auth::{sha256_hex, User},
    error::{AppError, Res},
    App,
};
use axum::{
    extract::{Path, Query, State},
    http::header,
    response::{IntoResponse, Response},
};
use image::{ImageFormat, ImageReader, Limits};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use std::{io::Cursor, path::PathBuf};

pub const MAX_BYTES: usize = 25 << 20;
const WIDTHS: &[u32] = &[160, 320, 480, 640, 960, 1280, 1920];

fn path(app: &App, hash: &str, suffix: &str) -> PathBuf { app.cfg.data.join("art").join(&hash[..2]).join(format!("{hash}{suffix}")) }

fn reader(b: &[u8]) -> Res<ImageReader<Cursor<&[u8]>>> {
    let mut r = ImageReader::new(Cursor::new(b)).with_guessed_format()?;
    if !matches!(r.format(), Some(ImageFormat::Jpeg | ImageFormat::Png | ImageFormat::WebP | ImageFormat::Gif)) {
        return Err(AppError::bad("Use a JPEG, PNG, WebP or GIF image."));
    }
    let mut l = Limits::default();
    l.max_image_width = Some(12000);
    l.max_image_height = Some(12000);
    l.max_alloc = Some(400 << 20);
    r.limits(l);
    Ok(r)
}

/// Keeps an image under its hash and returns the hash.
pub async fn store(app: &App, bytes: Vec<u8>) -> Res<String> {
    if bytes.len() > MAX_BYTES { return Err(AppError::bad("Images can be at most 25 MB.")); }
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
        let r = reader(&bytes)?;
        let mime = r.format().unwrap().to_mime_type();
        let (w, h) = r.into_dimensions().map_err(|_| AppError::bad("That image is damaged."))?;
        if w < 8 || h < 8 { return Err(AppError::bad("That image is too small.")); }
        let hash = sha256_hex(&bytes);
        let p = path(&app, &hash, "");
        std::fs::create_dir_all(p.parent().unwrap())?;
        let tmp = p.with_extension(crate::auth::random_token(6));
        std::fs::write(&tmp, &bytes)?;
        std::fs::rename(tmp, p)?;
        app.db.get().execute("INSERT OR IGNORE INTO art VALUES(?,?,?,?)", params![hash, mime, w, h])?;
        Ok(hash)
    }).await?
}

#[derive(Deserialize)]
pub struct Q { w: Option<u32> }

fn reply(mime: &str, b: Vec<u8>) -> Response {
    ([(header::CONTENT_TYPE, mime), (header::CACHE_CONTROL, "private, max-age=31536000, immutable"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")], b).into_response()
}

/// Makes the smaller copies covers and banners are shown at, ahead of time, so the first person to
/// see a picture doesn't wait for it to be resized.
pub async fn warm(app: App) {
    loop {
        let list: Vec<(String, u32)> = app.db.get().prepare("SELECT hash,width FROM art WHERE width>320").and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<Vec<_>, _>>()).unwrap_or_default();
        for (hash, width) in list {
            for w in [320u32, 480, 960] {
                if w >= width || path(&app, &hash, &format!(".{w}")).exists() { continue; }
                let _ = small(&app, &hash, w).await;
            }
        }
        tokio::time::sleep(std::time::Duration::from_secs(600)).await;
    }
}

/// `?w=` gives a smaller copy, made once and kept.
pub async fn get(State(app): State<App>, _u: User, Path(hash): Path<String>, Query(q): Query<Q>) -> Res<Response> {
    if hash.len() != 64 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) { return Err(AppError::not_found("That image")); }
    let row = app.db.get().query_row("SELECT mime,width FROM art WHERE hash=?", [&hash], |r| Ok((r.get::<_, String>(0)?, r.get::<_, u32>(1)?))).optional()?;
    let (mime, width) = row.ok_or_else(|| AppError::not_found("That image"))?;
    let full = path(&app, &hash, "");
    let target = q.w.and_then(|w| WIDTHS.iter().copied().find(|x| *x >= w)).filter(|w| *w < width);
    let Some(w) = target else { return Ok(reply(&mime, tokio::fs::read(full).await?)) };
    let out = small(&app, &hash, w).await?;
    let sniff = |b: &[u8]| if b.starts_with(b"\x89PNG") { "image/png" } else { "image/jpeg" };
    Ok(reply(sniff(&out), out))
}

async fn small(app: &App, hash: &str, w: u32) -> Res<Vec<u8>> {
    let full = path(app, hash, "");
    let small = path(app, hash, &format!(".{w}"));
    if let Ok(b) = tokio::fs::read(&small).await { return Ok(b); }
    let _permit = app.resize.acquire().await?;
    tokio::task::spawn_blocking(move || -> Res<Vec<u8>> {
        if let Ok(b) = std::fs::read(&small) { return Ok(b); }
        let b = std::fs::read(full)?;
        let img = reader(&b)?.decode()?.thumbnail(w, u32::MAX);
        let mut out = vec![];
        let alpha = img.color().has_alpha() && img.to_rgba8().pixels().any(|p| p[3] < 250);
        if alpha {
            img.write_to(&mut Cursor::new(&mut out), ImageFormat::Png)?;
        } else {
            image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 84).encode_image(&img.to_rgb8())?;
        }
        std::fs::write(small, &out)?;
        Ok(out)
    }).await?
}

#[derive(Deserialize)]
pub struct Remote { url: String }

/// Lets clients look at art the databases offer without contacting those sites themselves.
pub async fn remote(State(app): State<App>, _u: User, Query(q): Query<Remote>) -> Res<Response> {
    let b = app.providers().image(&q.url).await.map_err(|e| AppError::bad(format!("Couldn't load that image: {e}")))?;
    let mime = reader(&b)?.format().unwrap().to_mime_type();
    Ok(reply(mime, b))
}
