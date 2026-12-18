use crate::{
    auth::{hex, User},
    db::now,
    error::{AppError, Res, J},
    files::*,
    App,
};
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use percent_encoding::{utf8_percent_encode, NON_ALPHANUMERIC};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashMap, io, path::PathBuf};

struct Ver { game: i64, label: String, kind: String, name: String, root: PathBuf, size: i64, count: i64, chunk: u64, dirs: Vec<String>, title: String }

fn version(app: &App, u: &User, id: i64) -> Res<Ver> {
    let v = app.db.get().query_row(
        "SELECT v.game_id,v.label,v.kind,v.name,v.root,v.size,v.file_count,v.chunk_size,v.dirs,g.title,g.status FROM versions v JOIN games g ON g.id=v.game_id WHERE v.id=?", [id],
        |r| Ok((Ver { game: r.get(0)?, label: r.get(1)?, kind: r.get(2)?, name: r.get(3)?, root: app.cfg.library.join(r.get::<_, String>(4)?), size: r.get(5)?, count: r.get(6)?,
            chunk: r.get::<_, i64>(7)? as u64, dirs: serde_json::from_str(&r.get::<_, String>(8)?).unwrap_or_default(), title: r.get(9)? }, r.get::<_, String>(10)?))).optional()?;
    let (v, status) = v.ok_or_else(|| AppError::not_found("That version"))?;
    if status != "active" && u.role < crate::auth::Role::Admin { return Err(AppError::not_found("That version")); }
    Ok(v)
}

fn count_download(app: &App, u: &User, game: i64) -> Res<()> {
    // Resuming or re-reading the manifest within a day doesn't count twice.
    app.db.get().execute("INSERT INTO downloads(game_id,user_id,at) SELECT ?1,?2,?3 WHERE NOT EXISTS(SELECT 1 FROM downloads WHERE game_id=?1 AND user_id=?2 AND at>?3-86400)", params![game, u.id, now()])?;
    Ok(())
}

#[derive(Deserialize)]
pub struct ManifestQ { #[serde(default)] start: u8 }

pub async fn manifest(State(app): State<App>, u: User, Path(id): Path<i64>, Query(q): Query<ManifestQ>) -> Res<Json<Value>> {
    let v = version(&app, &u, id)?;
    if q.start == 1 { count_download(&app, &u, v.game)?; }
    let db = app.db.get();
    let files = db.prepare("SELECT path,size,exec,hashes FROM version_files WHERE version_id=? ORDER BY idx")?
        .query_map([id], |r| Ok(json!({"path": r.get::<_, String>(0)?, "size": r.get::<_, i64>(1)?, "exec": r.get::<_, bool>(2)?, "hashes": hex(&r.get::<_, Vec<u8>>(3)?)})))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"version_id": id, "game_id": v.game, "title": v.title, "label": v.label, "kind": v.kind, "name": v.name, "size": v.size,
        "file_count": v.count, "chunk_size": v.chunk, "dirs": v.dirs, "files": files})))
}

#[derive(Deserialize)]
pub struct WantChunks { chunks: Vec<(u32, u32)> }

/// Answers with the asked-for chunks as frames, in order. The client checks each hash.
pub async fn chunks(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<WantChunks>) -> Res<Response> {
    let v = version(&app, &u, id)?;
    if b.chunks.is_empty() || b.chunks.len() > 8192 { return Err(AppError::bad("Ask for 1 to 8192 chunks at a time.")); }
    let mut plan = Vec::with_capacity(b.chunks.len());
    let mut total = 0u64;
    {
        let db = app.db.get();
        let mut q = db.prepare_cached("SELECT path,size,substr(hashes,?,32) FROM version_files WHERE version_id=? AND idx=?")?;
        for (f, c) in b.chunks {
            let (p, size, h) = q.query_row(params![c as i64 * 32 + 1, id, f], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64, r.get::<_, Vec<u8>>(2)?)))
                .optional()?.ok_or_else(|| AppError::bad(format!("This version has no file {f}.")))?;
            let len = chunk_len(size, v.chunk, c as u64).filter(|_| h.len() == 32).ok_or_else(|| AppError::bad(format!("File {f} has no chunk {c}.")))?;
            total += len + FRAME as u64;
            plan.push((f, c, v.root.join(p), len as usize, h));
        }
    }
    if total > 256 << 20 { return Err(AppError::bad("Ask for at most 256 MB at a time.")); }
    let (tx, rx) = tokio::sync::mpsc::channel::<io::Result<Bytes>>(2);
    let chunk = v.chunk;
    tokio::task::spawn_blocking(move || {
        for (f, c, p, len, h) in plan {
            let r = read_at(&p, c as u64 * chunk, len);
            if let Err(e) = &r { tracing::error!("reading {p:?}: {e}"); }
            let stop = r.is_err();
            if tx.blocking_send(Ok(Bytes::copy_from_slice(&frame_header(f, c, len as u32, &h)))).is_err() { return; }
            if tx.blocking_send(r.map(Bytes::from)).is_err() || stop { return; }
        }
    });
    Ok(([(header::CONTENT_TYPE, "application/octet-stream".to_string()), (header::CONTENT_LENGTH, total.to_string())],
        Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx))).into_response())
}

fn disposition(name: &str) -> String {
    let ascii: String = name.chars().map(|c| if c.is_ascii() && !c.is_ascii_control() && !"\"\\/;%".contains(c) { c } else { '_' }).collect();
    format!("attachment; filename=\"{ascii}\"; filename*=UTF-8''{}", utf8_percent_encode(name, NON_ALPHANUMERIC))
}

fn parse_range(h: &str, size: u64) -> Option<Result<(u64, u64), ()>> {
    let r = h.strip_prefix("bytes=")?;
    if r.contains(',') { return None; }
    let (a, b) = r.split_once('-')?;
    let (from, to) = match (a.parse::<u64>(), b.parse::<u64>()) {
        (Ok(a), Ok(b)) if a <= b => (a, b.min(size.saturating_sub(1))),
        (Ok(a), Err(_)) if b.is_empty() => (a, size.saturating_sub(1)),
        (Err(_), Ok(n)) if a.is_empty() && n > 0 => (size.saturating_sub(n), size.saturating_sub(1)),
        _ => return None,
    };
    Some(if from >= size { Err(()) } else { Ok((from, to)) })
}

/// One file over plain HTTP, with Range support, for browsers, curl and download managers.
pub async fn file(State(app): State<App>, u: User, Path((id, idx)): Path<(i64, i64)>, headers: HeaderMap) -> Res<Response> {
    let v = version(&app, &u, id)?;
    let (path, size, hashes) = app.db.get().query_row("SELECT path,size,hashes FROM version_files WHERE version_id=? AND idx=?", params![id, idx],
        |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64, r.get::<_, Vec<u8>>(2)?))).optional()?.ok_or_else(|| AppError::not_found("That file"))?;
    let etag = format!("\"{}\"", &crate::auth::sha256_hex(&hashes)[..32]);
    let range = headers.get(header::RANGE).and_then(|h| h.to_str().ok())
        .filter(|_| headers.get(header::IF_RANGE).is_none_or(|v| v.as_bytes() == etag.as_bytes())).and_then(|h| parse_range(h, size));
    let name = path.rsplit('/').next().unwrap_or("file").to_string();
    let base = [(header::ACCEPT_RANGES, "bytes".to_string()), (header::ETAG, etag), (header::CONTENT_TYPE, "application/octet-stream".into()), (header::CONTENT_DISPOSITION, disposition(&name))];
    let full = v.root.join(path);
    Ok(match range {
        Some(Err(())) => (StatusCode::RANGE_NOT_SATISFIABLE, [(header::CONTENT_RANGE, format!("bytes */{size}"))]).into_response(),
        Some(Ok((a, b))) => (StatusCode::PARTIAL_CONTENT, base, [(header::CONTENT_RANGE, format!("bytes {a}-{b}/{size}")), (header::CONTENT_LENGTH, (b - a + 1).to_string())], stream(full, a, b - a + 1)).into_response(),
        None => {
            if v.count == 1 { count_download(&app, &u, v.game)?; }
            (base, [(header::CONTENT_LENGTH, size.to_string())], stream(full, 0, size)).into_response()
        }
    })
}

/// The whole version as one uncompressed ZIP64, built while it is sent.
pub async fn archive(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Response> {
    let v = version(&app, &u, id)?;
    count_download(&app, &u, v.game)?;
    struct E { name: String, path: PathBuf, size: u64, mode: u32 }
    let prefix = if v.kind == "folder" { format!("{}/", v.name) } else { String::new() };
    let mut items: Vec<E> = v.dirs.iter().map(|d| E { name: format!("{prefix}{d}/"), path: PathBuf::new(), size: 0, mode: 0o40755 }).collect();
    items.extend(app.db.get().prepare("SELECT path,size,exec FROM version_files WHERE version_id=? ORDER BY idx")?
        .query_map([id], |r| { let p: String = r.get(0)?; Ok(E { name: format!("{prefix}{p}"), path: v.root.join(&p), size: r.get::<_, i64>(1)? as u64, mode: if r.get(2)? { 0o100755 } else { 0o100644 } }) })?
        .collect::<Result<Vec<_>, _>>()?);
    let total: u64 = items.iter().map(|e| 30 + 20 + 24 + 46 + 28 + 2 * e.name.len() as u64 + e.size).sum::<u64>() + 56 + 20 + 22;
    let (tx, rx) = tokio::sync::mpsc::channel::<io::Result<Bytes>>(4);
    tokio::task::spawn_blocking(move || {
        let send = |b: Vec<u8>| tx.blocking_send(Ok(b.into())).is_ok();
        let mut central: Vec<u8> = vec![];
        let mut off = 0u64;
        const DATE: u16 = (46 << 9) | (1 << 5) | 1; // 2026-01-01
        for e in &items {
            let n = e.name.as_bytes();
            let start = off;
            let mut h = Vec::with_capacity(50 + n.len());
            h.extend(0x04034b50u32.to_le_bytes());
            for x in [45u16, 0x0808, 0, 0, DATE] { h.extend(x.to_le_bytes()); }
            for x in [0u32, u32::MAX, u32::MAX] { h.extend(x.to_le_bytes()); }
            h.extend((n.len() as u16).to_le_bytes());
            h.extend(20u16.to_le_bytes());
            h.extend(n);
            h.extend(1u16.to_le_bytes());
            h.extend(16u16.to_le_bytes());
            h.extend(e.size.to_le_bytes());
            h.extend(e.size.to_le_bytes());
            off += h.len() as u64;
            if !send(h) { return; }
            let mut crc = crc32fast::Hasher::new();
            let mut at = 0;
            while at < e.size {
                let len = (e.size - at).min(1 << 20);
                match read_at(&e.path, at, len as usize) {
                    Ok(b) => { crc.update(&b); if !send(b) { return; } }
                    Err(x) => { tracing::error!("reading {:?}: {x}", e.path); let _ = tx.blocking_send(Err(x)); return; }
                }
                at += len;
            }
            let crc = crc.finalize();
            let mut d = Vec::with_capacity(24);
            d.extend(0x08074b50u32.to_le_bytes());
            d.extend(crc.to_le_bytes());
            d.extend(e.size.to_le_bytes());
            d.extend(e.size.to_le_bytes());
            off += e.size + 24;
            if !send(d) { return; }
            central.extend(0x02014b50u32.to_le_bytes());
            for x in [(3u16 << 8) | 45, 45, 0x0808, 0, 0, DATE] { central.extend(x.to_le_bytes()); }
            for x in [crc, u32::MAX, u32::MAX] { central.extend(x.to_le_bytes()); }
            for x in [n.len() as u16, 28, 0, 0, 0] { central.extend(x.to_le_bytes()); }
            central.extend((e.mode << 16).to_le_bytes());
            central.extend(u32::MAX.to_le_bytes());
            central.extend(n);
            central.extend(1u16.to_le_bytes());
            central.extend(24u16.to_le_bytes());
            for x in [e.size, e.size, start] { central.extend(x.to_le_bytes()); }
        }
        let (cd, n) = (central.len() as u64, items.len() as u64);
        let mut t = central;
        t.extend(0x06064b50u32.to_le_bytes());
        t.extend(44u64.to_le_bytes());
        for x in [(3u16 << 8) | 45, 45] { t.extend(x.to_le_bytes()); }
        t.extend([0u8; 8]);
        for x in [n, n, cd, off] { t.extend(x.to_le_bytes()); }
        t.extend(0x07064b50u32.to_le_bytes());
        t.extend(0u32.to_le_bytes());
        t.extend((off + cd).to_le_bytes());
        t.extend(1u32.to_le_bytes());
        t.extend(0x06054b50u32.to_le_bytes());
        for x in [0u16, 0, u16::MAX, u16::MAX] { t.extend(x.to_le_bytes()); }
        for x in [u32::MAX, u32::MAX] { t.extend(x.to_le_bytes()); }
        t.extend(0u16.to_le_bytes());
        send(t);
    });
    Ok(([(header::CONTENT_TYPE, "application/zip".to_string()), (header::CONTENT_LENGTH, total.to_string()), (header::CONTENT_DISPOSITION, disposition(&format!("{}.zip", v.name)))],
        Body::from_stream(tokio_stream::wrappers::ReceiverStream::new(rx))).into_response())
}

/// Re-reads every file of a version and compares it with the hashes taken at upload.
pub async fn verify(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    u.need(crate::auth::Role::Admin)?;
    let v = version(&app, &u, id)?;
    let files = app.db.get().prepare("SELECT path,size,hashes FROM version_files WHERE version_id=?")?
        .query_map([id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64, r.get::<_, Vec<u8>>(2)?)))?.collect::<Result<Vec<_>, _>>()?;
    let damaged = tokio::task::spawn_blocking(move || {
        files.into_iter().filter(|(p, size, h)| (0..chunks_in(*size, v.chunk)).any(|c| {
            let len = chunk_len(*size, v.chunk, c).unwrap() as usize;
            !read_at(&v.root.join(p), c * v.chunk, len).is_ok_and(|b| sha256(&b)[..] == h[c as usize * 32..][..32])
        })).map(|f| f.0).collect::<Vec<_>>()
    }).await?;
    Ok(Json(json!({"ok": damaged.is_empty(), "damaged": damaged})))
}

pub async fn delete(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    u.need(crate::auth::Role::Admin)?;
    let v = version(&app, &u, id)?;
    app.db.get().execute("DELETE FROM versions WHERE id=?", [id])?;
    app.db.audit(u.who(), "delete_version", &format!("{} ({})", v.title, v.label));
    tokio::task::spawn_blocking(move || std::fs::remove_dir_all(v.root)).await?.ok();
    Ok(Json(json!({"ok": true})))
}

pub fn versions_json(db: &rusqlite::Connection, game: i64) -> Res<Vec<Value>> {
    let names: HashMap<i64, String> = db.prepare("SELECT id,username FROM users")?.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
    let v = db.prepare_cached("SELECT id,label,kind,name,size,file_count,uploader_id,created_at,reused FROM versions WHERE game_id=? ORDER BY created_at DESC,id DESC")?
        .query_map([game], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "label": r.get::<_, String>(1)?, "kind": r.get::<_, String>(2)?, "name": r.get::<_, String>(3)?, "size": r.get::<_, i64>(4)?,
            "file_count": r.get::<_, i64>(5)?, "uploader": r.get::<_, Option<i64>>(6)?.and_then(|i| names.get(&i)), "created_at": r.get::<_, i64>(7)?, "reused": r.get::<_, i64>(8)?})))?.collect::<Result<Vec<_>, _>>()?;
    let v = v.into_iter().map(|mut x| { x["check"] = crate::verify::check_json(db, x["id"].as_i64().unwrap_or(0)); x }).collect();
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::parse_range;
    #[test]
    fn ranges() {
        assert_eq!(parse_range("bytes=0-9", 100), Some(Ok((0, 9))));
        assert_eq!(parse_range("bytes=90-", 100), Some(Ok((90, 99))));
        assert_eq!(parse_range("bytes=-10", 100), Some(Ok((90, 99))));
        assert_eq!(parse_range("bytes=5-999", 100), Some(Ok((5, 99))));
        assert_eq!(parse_range("bytes=100-", 100), Some(Err(())));
        assert_eq!(parse_range("bytes=9-5", 100), None);
    }
}
