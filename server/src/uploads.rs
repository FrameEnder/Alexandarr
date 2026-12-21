use crate::{
    auth::{random_token, Role, User},
    db::now,
    error::{AppError, Res, J},
    files::*,
    App,
};
use axum::{
    body::Body,
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use bytes::{Buf, Bytes, BytesMut};
use futures::StreamExt;
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{collections::HashSet, path::PathBuf};

#[derive(Deserialize)]
pub struct NewFile {
    path: String,
    size: u64,
    #[serde(default)]
    exec: bool,
}

#[derive(Deserialize)]
pub struct NewUpload {
    name: String,
    kind: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    label: String,
    #[serde(default)]
    platform: String,
    game_id: Option<i64>,
    files: Vec<NewFile>,
    #[serde(default)]
    dirs: Vec<String>,
}

#[derive(Deserialize)]
pub struct Check { files: Vec<CheckFile> }
#[derive(Deserialize)]
pub struct CheckFile { name: String, size: i64 }

/// Which of these files the archive already holds, by name and size. Lets a batch skip them.
pub async fn check(State(app): State<App>, _u: User, J(b): J<Check>) -> Res<Json<Value>> {
    if b.files.len() > 100_000 { return Err(AppError::bad("Check at most 100,000 files at a time.")); }
    let known = tokio::task::spawn_blocking(move || -> Res<Vec<usize>> {
        let mut want: std::collections::HashMap<(String, i64), Vec<usize>> = Default::default();
        for (i, f) in b.files.into_iter().enumerate() { want.entry((f.name.to_lowercase(), f.size)).or_default().push(i); }
        let mut out = vec![];
        let db = app.db.get();
        let mut q = db.prepare("SELECT f.path,f.size FROM version_files f JOIN versions v ON v.id=f.version_id JOIN games g ON g.id=v.game_id WHERE g.status='active'")?;
        let mut rows = q.query([])?;
        while let Some(r) = rows.next()? {
            let p: String = r.get(0)?;
            if let Some(i) = want.remove(&(p.rsplit('/').next().unwrap_or("").to_lowercase(), r.get(1)?)) { out.extend(i); }
        }
        out.sort_unstable();
        Ok(out)
    }).await??;
    Ok(Json(json!({"known": known})))
}

fn staging(app: &App, id: &str) -> PathBuf { app.cfg.library.join(".incoming").join(id) }

pub async fn create(State(app): State<App>, u: User, J(b): J<NewUpload>) -> Res<(StatusCode, Json<Value>)> {
    if b.kind != "file" && b.kind != "folder" { return Err(AppError::bad("kind must be \"file\" or \"folder\".")); }
    if b.files.is_empty() { return Err(AppError::bad("There are no files in this upload.")); }
    if b.kind == "file" && b.files.len() != 1 { return Err(AppError::bad("A \"file\" upload holds exactly one file.")); }
    if b.files.len() > 1_000_000 { return Err(AppError::bad("An upload can hold at most 1,000,000 files.")); }
    let name = clean_path(b.name.trim())?;
    if name.contains('/') { return Err(AppError::bad("name must be a single file or folder name.")); }
    let mut seen = HashSet::new();
    let mut files = Vec::with_capacity(b.files.len());
    let mut size = 0u64;
    for f in &b.files {
        let p = clean_path(&f.path)?;
        if !seen.insert(p.clone()) { return Err(AppError::bad(format!("{p:?} is listed twice."))); }
        if f.size > 1 << 44 { return Err(AppError::bad(format!("{p:?} is larger than 16 TB."))); }
        size = size.checked_add(f.size).filter(|s| *s < 1 << 50).ok_or_else(|| AppError::bad("This upload is too large."))?;
        files.push((p, f.size, f.exec));
    }
    // A path can't be both a file and a folder.
    for (p, ..) in &files {
        let mut q = p.as_str();
        while let Some((parent, _)) = q.rsplit_once('/') {
            if seen.contains(parent) { return Err(AppError::bad(format!("{parent:?} is listed as both a file and a folder."))); }
            q = parent;
        }
    }
    let dirs = b.dirs.iter().map(|d| clean_path(d)).collect::<Res<Vec<_>>>()?;
    if dirs.iter().any(|d| seen.contains(d)) { return Err(AppError::bad("A path is listed as both a file and a folder.")); }
    if let Some((free, _)) = free_space(&app.cfg.library) {
        let pending: i64 = app.db.get().query_row("SELECT COALESCE(SUM(size-received),0) FROM uploads WHERE done_version IS NULL", [], |r| r.get(0))?;
        if size + pending as u64 + (512 << 20) > free {
            return Err(AppError::new(StatusCode::INSUFFICIENT_STORAGE, "no_space", "The server doesn't have enough free space for this upload."));
        }
    }
    let id = random_token(20);
    let mut db = app.db.get();
    if let Some(g) = b.game_id {
        let ok = db.query_row("SELECT 1 FROM games WHERE id=? AND status='active'", [g], |_| Ok(())).optional()?.is_some();
        if !ok && u.role < Role::Admin { return Err(AppError::not_found("That game")); }
    }
    let tx = db.transaction()?;
    tx.execute(
        "INSERT INTO uploads(id,user_id,game_id,name,title,label,kind,platform,size,file_count,chunk_size,dirs,created_at,updated_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?13)",
        params![id, u.id, b.game_id, name, b.title.trim(), b.label.trim(), b.kind, b.platform.trim(), size as i64, files.len() as i64, CHUNK as i64, serde_json::to_string(&dirs)?, now()],
    )?;
    {
        let mut q = tx.prepare("INSERT INTO upload_files(upload_id,idx,path,size,exec) VALUES(?,?,?,?,?)")?;
        for (i, (p, s, x)) in files.iter().enumerate() { q.execute(params![id, i as i64, p, *s as i64, x])?; }
    }
    tx.commit()?;
    drop(db);
    app.checked_uploads.lock().insert(id.clone());
    Ok((StatusCode::CREATED, Json(json!({"id": id, "chunk_size": CHUNK, "size": size, "received": 0, "file_count": files.len(), "have": []}))))
}

struct Up { user_id: i64, size: i64, file_count: i64 }

fn owned(app: &App, u: &User, id: &str) -> Res<Up> {
    let up = app.db.get().query_row("SELECT user_id,size,file_count FROM uploads WHERE id=?", [id],
        |r| Ok(Up { user_id: r.get(0)?, size: r.get(1)?, file_count: r.get(2)? })).optional()?;
    up.filter(|x| x.user_id == u.id || u.role == Role::Admin).ok_or_else(|| AppError::not_found("That upload"))
}

pub async fn list(State(app): State<App>, u: User) -> Res<Json<Value>> {
    let db = app.db.get();
    let mut q = db.prepare("SELECT id,name,title,label,kind,size,received,file_count,created_at,updated_at FROM uploads WHERE user_id=? AND done_version IS NULL ORDER BY created_at DESC")?;
    let v = q.query_map([u.id], |r| Ok(json!({"id": r.get::<_, String>(0)?, "name": r.get::<_, String>(1)?, "title": r.get::<_, String>(2)?, "label": r.get::<_, String>(3)?,
        "kind": r.get::<_, String>(4)?, "size": r.get::<_, i64>(5)?, "received": r.get::<_, i64>(6)?, "file_count": r.get::<_, i64>(7)?,
        "created_at": r.get::<_, i64>(8)?, "updated_at": r.get::<_, i64>(9)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(Value::Array(v)))
}

/// After a restart, what the database says arrived may not have reached the disk (a power cut).
/// The first time an old upload is touched, re-read its chunks and forget any that don't match.
async fn recheck(app: &App, id: &str) -> Res<()> {
    let _guard = app.recheck.lock().await;
    if app.checked_uploads.lock().contains(id) { return Ok(()); }
    let (a, i) = (app.clone(), id.to_string());
    tokio::task::spawn_blocking(move || -> Res<()> {
        let rows = {
            let db = a.db.get();
            let mut q = db.prepare("SELECT c.file,c.chunk,c.hash,f.path,f.size FROM upload_chunks c JOIN upload_files f ON f.upload_id=c.upload_id AND f.idx=c.file WHERE c.upload_id=?")?;
            let r = q.query_map([&i], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, Vec<u8>>(2)?, r.get::<_, String>(3)?, r.get::<_, i64>(4)?)))?.collect::<Result<Vec<_>, _>>()?;
            r
        };
        let dir = staging(&a, &i);
        for (f, c, h, p, s) in rows {
            let len = chunk_len(s as u64, CHUNK, c as u64).unwrap_or(0);
            let good = read_at(&dir.join(p), c as u64 * CHUNK, len as usize).is_ok_and(|b| sha256(&b)[..] == h[..]);
            if !good {
                let db = a.db.get();
                db.execute("DELETE FROM upload_chunks WHERE upload_id=? AND file=? AND chunk=?", params![i, f, c])?;
                db.execute("UPDATE uploads SET received=received-? WHERE id=?", params![len as i64, i])?;
            }
        }
        Ok(())
    }).await??;
    app.checked_uploads.lock().insert(id.to_string());
    Ok(())
}

/// A finished upload: its game and version.
fn done(app: &App, id: &str) -> Res<Option<(i64, i64)>> {
    Ok(app.db.get().query_row("SELECT done_game,done_version FROM uploads WHERE id=? AND done_version IS NOT NULL", [id], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
}

pub async fn get(State(app): State<App>, u: User, Path(id): Path<String>) -> Res<Json<Value>> {
    owned(&app, &u, &id)?;
    if let Some((g, v)) = done(&app, &id)? { return Ok(Json(json!({"id": id, "state": "done", "game_id": g, "version_id": v}))); }
    recheck(&app, &id).await?;
    let db = app.db.get();
    let mut v = db.query_row("SELECT name,size,received,file_count,chunk_size,kind FROM uploads WHERE id=?", [&id], |r| Ok(json!({
        "id": id, "name": r.get::<_, String>(0)?, "size": r.get::<_, i64>(1)?, "received": r.get::<_, i64>(2)?, "file_count": r.get::<_, i64>(3)?,
        "chunk_size": r.get::<_, i64>(4)?, "kind": r.get::<_, String>(5)?})))?;
    // Runs of chunks already stored: [file, first chunk, count].
    let mut runs: Vec<[i64; 3]> = vec![];
    let mut q = db.prepare("SELECT file,chunk FROM upload_chunks WHERE upload_id=? ORDER BY file,chunk")?;
    let mut rows = q.query([&id])?;
    while let Some(r) = rows.next()? {
        let (f, c): (i64, i64) = (r.get(0)?, r.get(1)?);
        match runs.last_mut() {
            Some(l) if l[0] == f && l[1] + l[2] == c => l[2] += 1,
            _ => runs.push([f, c, 1]),
        }
    }
    v["have"] = json!(runs);
    Ok(Json(v))
}

/// Body: any number of frames. Frames with a wrong hash are reported in `bad` and must be sent again.
pub async fn chunks(State(app): State<App>, u: User, Path(id): Path<String>, body: Body) -> Res<Json<Value>> {
    owned(&app, &u, &id)?;
    recheck(&app, &id).await?;
    let dir = staging(&app, &id);
    let mut stream = body.into_data_stream();
    let mut buf = BytesMut::new();
    let mut done: Vec<(u32, u32, [u8; 32], u32)> = vec![];
    let mut bad: Vec<[u32; 2]> = vec![];
    let result: Res<()> = async {
        loop {
            while buf.len() < FRAME {
                match stream.next().await {
                    Some(b) => buf.extend_from_slice(&b.map_err(|_| AppError::bad("The connection dropped during the upload."))?),
                    None if buf.is_empty() => return Ok(()),
                    None => return Err(AppError::bad("The body ended inside a frame header.")),
                }
            }
            let mut h = buf.split_to(FRAME);
            let (f, c, len) = (h.get_u32(), h.get_u32(), h.get_u32());
            let claimed: [u8; 32] = h[..].try_into().unwrap();
            let (path, size) = app.db.get().prepare_cached("SELECT path,size FROM upload_files WHERE upload_id=? AND idx=?")?
                .query_row(params![id, f], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64))).optional()?
                .ok_or_else(|| AppError::bad(format!("This upload has no file {f}.")))?;
            if chunk_len(size, CHUNK, c as u64) != Some(len as u64) { return Err(AppError::bad(format!("Chunk {c} of file {f} has the wrong length."))); }
            buf.reserve((len as usize).saturating_sub(buf.len()));
            while buf.len() < len as usize {
                match stream.next().await {
                    Some(b) => buf.extend_from_slice(&b.map_err(|_| AppError::bad("The connection dropped during the upload."))?),
                    None => return Err(AppError::bad("The body ended inside a chunk.")),
                }
            }
            let data: Bytes = buf.split_to(len as usize).freeze();
            let target = dir.join(path);
            let hash = tokio::task::spawn_blocking(move || -> std::io::Result<Option<[u8; 32]>> {
                let h = sha256(&data);
                // An all-zero hash means the sender couldn't compute one (a browser on plain HTTP).
                if claimed != [0; 32] && claimed != h { return Ok(None); }
                write_at(&target, c as u64 * CHUNK, &data)?;
                Ok(Some(h))
            }).await?.map_err(|e| match e.raw_os_error() {
                Some(libc::ENOSPC) => AppError::new(StatusCode::INSUFFICIENT_STORAGE, "no_space", "The server ran out of disk space."),
                _ => e.into(),
            })?;
            match hash { Some(h) => done.push((f, c, h, len)), None => bad.push([f, c]) }
        }
    }.await;
    // Record what did arrive even if the connection dropped part-way.
    if !done.is_empty() {
        let mut db = app.db.get();
        let tx = db.transaction()?;
        let mut bytes = 0i64;
        // The upload may have been cancelled meanwhile.
        if tx.query_row("SELECT 1 FROM uploads WHERE id=?", [&id], |_| Ok(())).optional()?.is_none() { return Err(AppError::not_found("That upload")); }
        for (f, c, h, len) in &done {
            let new = tx.prepare_cached("INSERT INTO upload_chunks VALUES(?,?,?,?) ON CONFLICT DO NOTHING")?.execute(params![id, f, c, &h[..]])?;
            if new == 0 {
                tx.prepare_cached("UPDATE upload_chunks SET hash=? WHERE upload_id=? AND file=? AND chunk=?")?.execute(params![&h[..], id, f, c])?;
            } else {
                bytes += *len as i64;
            }
        }
        tx.execute("UPDATE uploads SET received=received+?, updated_at=? WHERE id=?", params![bytes, now(), id])?;
        tx.commit()?;
    }
    result?;
    Ok(Json(json!({"stored": done.len(), "bad": bad})))
}

#[derive(Deserialize)]
pub struct Reuse { files: Vec<Vec<String>> }

/// The client sends the SHA-256 of every chunk it is about to upload. Chunks that earlier versions of the
/// same game already hold are copied on the server (shared on disk where the file system allows), so only
/// what changed crosses the network.
pub async fn reuse(State(app): State<App>, u: User, Path(id): Path<String>, J(b): J<Reuse>) -> Res<Json<Value>> {
    owned(&app, &u, &id)?;
    let (a, i) = (app.clone(), id.clone());
    let (n, bytes) = tokio::task::spawn_blocking(move || reuse_chunks(&a, &i, &b.files)).await??;
    Ok(Json(json!({"chunks": n, "bytes": bytes})))
}

fn reuse_chunks(app: &App, id: &str, want: &[Vec<String>]) -> Res<(u64, u64)> {
    use std::collections::HashMap;
    struct Src { root: String, path: String, chunk: u64, len: u64 }
    let (game, files, have) = {
        let db = app.db.get();
        let game: Option<i64> = db.query_row("SELECT game_id FROM uploads WHERE id=?", [id], |r| r.get(0))?;
        let files: Vec<(String, u64)> = db.prepare("SELECT path,size FROM upload_files WHERE upload_id=? ORDER BY idx")?
            .query_map([id], |r| Ok((r.get(0)?, r.get::<_, i64>(1)? as u64)))?.collect::<Result<_, _>>()?;
        let have: HashSet<(u32, u32)> = db.prepare("SELECT file,chunk FROM upload_chunks WHERE upload_id=?")?
            .query_map([id], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<Result<_, _>>()?;
        (game, files, have)
    };
    let Some(game) = game else { return Ok((0, 0)) };
    if want.len() != files.len() { return Err(AppError::bad("Send one list of chunk hashes for each file.")); }
    // Every chunk the game's other versions hold, by hash.
    let mut known: HashMap<[u8; 32], Src> = HashMap::new();
    {
        let db = app.db.get();
        let mut q = db.prepare("SELECT v.root,f.path,f.size,f.hashes FROM version_files f JOIN versions v ON v.id=f.version_id WHERE v.game_id=? AND v.chunk_size=?")?;
        let mut rows = q.query(params![game, CHUNK as i64])?;
        while let Some(r) = rows.next()? {
            let (root, path, size, h): (String, String, i64, Vec<u8>) = (r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?);
            for (c, x) in h.chunks_exact(32).enumerate() {
                let Some(len) = chunk_len(size as u64, CHUNK, c as u64) else { break };
                known.entry(x.try_into().unwrap()).or_insert(Src { root: root.clone(), path: path.clone(), chunk: c as u64, len });
            }
        }
    }
    if known.is_empty() { return Ok((0, 0)); }
    let dir = staging(app, id);
    let (mut n, mut bytes) = (0u64, 0u64);
    let mut done: Vec<(u32, u32, [u8; 32])> = vec![];
    for (f, ((path, size), hashes)) in files.iter().zip(want).enumerate() {
        for (c, hex) in hashes.iter().enumerate() {
            let Some(len) = chunk_len(*size, CHUNK, c as u64) else { break };
            if have.contains(&(f as u32, c as u32)) { continue; }
            let Some(h) = unhex32(hex) else { return Err(AppError::bad("A chunk hash isn't 64 hex digits.")) };
            let Some(s) = known.get(&h).filter(|s| s.len == len) else { continue };
            let from = app.cfg.library.join(&s.root).join(&s.path);
            match copy_range(&from, s.chunk * CHUNK, &dir.join(path), c as u64 * CHUNK, len) {
                Ok(()) => { done.push((f as u32, c as u32, h)); n += 1; bytes += len; }
                Err(e) if e.raw_os_error() == Some(libc::ENOSPC) => return Err(AppError::new(StatusCode::INSUFFICIENT_STORAGE, "no_space", "The server ran out of disk space.")),
                // A missing or damaged earlier file: the client sends this chunk instead.
                Err(e) => tracing::warn!("couldn't reuse a chunk of {from:?}: {e}"),
            }
        }
    }
    if !done.is_empty() {
        let mut db = app.db.get();
        let tx = db.transaction()?;
        if tx.query_row("SELECT 1 FROM uploads WHERE id=?", [id], |_| Ok(())).optional()?.is_none() { return Err(AppError::not_found("That upload")); }
        for (f, c, h) in &done { tx.prepare_cached("INSERT OR REPLACE INTO upload_chunks VALUES(?,?,?,?)")?.execute(params![id, f, c, &h[..]])?; }
        tx.execute("UPDATE uploads SET received=received+?1, reused=reused+?1, updated_at=?2 WHERE id=?3", params![bytes as i64, now(), id])?;
        tx.commit()?;
    }
    Ok((n, bytes))
}

fn unhex32(s: &str) -> Option<[u8; 32]> {
    if s.len() != 64 { return None; }
    let mut o = [0u8; 32];
    for (i, b) in o.iter_mut().enumerate() { *b = u8::from_str_radix(s.get(i * 2..i * 2 + 2)?, 16).ok()?; }
    Some(o)
}

/// Safe to repeat: a client that missed the answer (a dropped connection, the app closed while a big game was
/// being put in place) gets the same result again, never a second copy of the game.
pub async fn complete(State(app): State<App>, u: User, Path(id): Path<String>) -> Res<Json<Value>> {
    let up = owned(&app, &u, &id)?;
    // Another request is finishing it: wait for that one.
    for _ in 0..7200 {
        if let Some((g, v)) = done(&app, &id)? { return Ok(Json(json!({"game_id": g, "version_id": v, "new_game": false}))); }
        if !app.finishing.lock().contains(&id) { break; }
        tokio::time::sleep(std::time::Duration::from_secs(1)).await;
    }
    recheck(&app, &id).await?;
    if !app.finishing.lock().insert(id.clone()) { return Err(AppError::conflict("This upload is already being finished.")); }
    let (a, i) = (app.clone(), id.clone());
    let r = tokio::task::spawn_blocking(move || finish(&a, &i, up)).await;
    app.finishing.lock().remove(&id);
    let (game, version, fresh, copy) = r??;
    if copy {
        app.db.audit(u.who(), "upload", &format!("Upload matched version {version} of game {game} exactly, so no copy was kept"));
        return Ok(Json(json!({"game_id": game, "version_id": version, "new_game": false, "already_there": true})));
    }
    app.db.audit(u.who(), "upload", &format!("Uploaded version {version} of game {game}"));
    if fresh { app.queue_meta(game); }
    Ok(Json(json!({"game_id": game, "version_id": version, "new_game": fresh})))
}

/// A version holding exactly these files (same sizes and contents, in any order), if there is one.
pub fn same_files(db: &rusqlite::Connection, files: &[(u64, &[u8])]) -> Res<Option<(i64, i64)>> {
    let Some((s0, h0)) = files.iter().find(|f| f.0 > 0) else { return Ok(None) };
    let mut want: Vec<(u64, &[u8])> = files.to_vec();
    want.sort();
    let cands: Vec<i64> = db.prepare_cached("SELECT version_id FROM version_files WHERE size=? AND hashes=?")?.query_map(params![*s0 as i64, h0], |r| r.get(0))?.collect::<Result<_, _>>()?;
    for v in cands {
        let mut have: Vec<(u64, Vec<u8>)> = db.prepare_cached("SELECT size,hashes FROM version_files WHERE version_id=?")?.query_map([v], |r| Ok((r.get::<_, i64>(0)? as u64, r.get(1)?)))?.collect::<Result<_, _>>()?;
        if have.len() != want.len() { continue; }
        have.sort();
        if have.iter().zip(&want).all(|(a, b)| a.0 == b.0 && a.1.as_slice() == b.1) {
            let g: i64 = db.query_row("SELECT game_id FROM versions WHERE id=?", [v], |r| r.get(0))?;
            return Ok(Some((g, v)));
        }
    }
    Ok(None)
}

/// Puts an upload in the library. Returns game, version, whether the game is new, and whether the upload was an
/// exact copy of a version already there (then nothing new is kept).
fn finish(app: &App, id: &str, up: Up) -> Res<(i64, i64, bool, bool)> {
    struct F { path: String, size: u64, exec: bool, hashes: Vec<u8> }
    let mut files: Vec<F>;
    let dirs: Vec<String>;
    let (name, title, label, kind, platform, mut game_id, user_id, reused): (String, String, String, String, String, Option<i64>, i64, i64);
    {
        let db = app.db.get();
        let d: String;
        (name, title, label, kind, platform, game_id, user_id, d, reused) = db.query_row(
            "SELECT name,title,label,kind,platform,game_id,user_id,dirs,reused FROM uploads WHERE id=?", [id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?, r.get(8)?)))?;
        dirs = serde_json::from_str(&d)?;
        files = db.prepare("SELECT path,size,exec FROM upload_files WHERE upload_id=? ORDER BY idx")?
            .query_map([id], |r| Ok(F { path: r.get(0)?, size: r.get::<_, i64>(1)? as u64, exec: r.get(2)?, hashes: vec![] }))?.collect::<Result<_, _>>()?;
        let mut q = db.prepare("SELECT file,chunk,hash FROM upload_chunks WHERE upload_id=? ORDER BY file,chunk")?;
        let mut rows = q.query([id])?;
        while let Some(r) = rows.next()? {
            let f = &mut files[r.get::<_, i64>(0)? as usize];
            if f.hashes.len() as i64 / 32 == r.get::<_, i64>(1)? { f.hashes.extend(r.get::<_, Vec<u8>>(2)?); }
        }
    }
    let missing: u64 = files.iter().map(|f| chunks_in(f.size, CHUNK) - f.hashes.len() as u64 / 32).sum();
    if missing > 0 { return Err(AppError::new(StatusCode::CONFLICT, "incomplete", format!("{missing} chunks are still missing."))); }
    // The same files are already in the archive: point at them instead of adding a duplicate.
    let found = same_files(&app.db.get(), &files.iter().map(|f| (f.size, f.hashes.as_slice())).collect::<Vec<_>>())?;
    if let Some((g, v)) = found {
        let mut db = app.db.get();
        let tx = db.transaction()?;
        mark_done(&tx, id, g, v)?;
        tx.commit()?;
        drop(db);
        let _ = std::fs::remove_dir_all(staging(app, id));
        return Ok((g, v, false, true));
    }

    let dir = staging(app, id);
    std::fs::create_dir_all(&dir)?;
    for d in &dirs { std::fs::create_dir_all(dir.join(d))?; }
    for f in &files {
        let p = dir.join(&f.path);
        if f.size == 0 { write_at(&p, 0, &[])?; }
        if f.exec {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&p, std::fs::Permissions::from_mode(0o755))?;
        }
        if std::fs::metadata(&p)?.len() != f.size { return Err(anyhow::anyhow!("{p:?} has the wrong size on disk").into()); }
    }
    sync_fs(&dir)?;

    let guess = if title.is_empty() { crate::meta::names::clean_title(&name, kind == "file") } else { title.chars().take(200).collect() };
    let root = format!("{} [{}]", slug(&guess), &id[..8]);
    std::fs::rename(&dir, app.cfg.library.join(&root))?;
    let commit = || -> Res<(i64, i64, bool, bool)> {
        let mut db = app.db.get();
        let tx = db.transaction()?;
        let fresh = game_id.is_none();
        if fresh {
            let plat = if platform.is_empty() { crate::meta::names::platform_by_ext(files.iter().map(|f| (f.path.as_str(), f.size))).unwrap_or("") } else { platform.as_str() };
            tx.execute("INSERT INTO games(title,sort_title,platform,uploader_id,created_at,updated_at,evidence) VALUES(?1,?2,?3,?4,?5,?5,?6)",
                params![guess, crate::meta::names::sort_title(&guess), plat, user_id, now(), json!({"platform_set": !platform.is_empty()}).to_string()])?;
            game_id = Some(tx.last_insert_rowid());
        }
        let g = game_id.unwrap();
        let label = if label.is_empty() {
            let v = crate::meta::names::version_in(&name);
            if v.is_empty() { if fresh { "Original upload".into() } else { name.clone() } } else { v }
        } else { label.clone() };
        tx.execute("INSERT INTO versions(game_id,label,kind,name,root,size,file_count,chunk_size,dirs,uploader_id,created_at,reused) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            params![g, label, kind, name, root, up.size, up.file_count, CHUNK as i64, serde_json::to_string(&dirs)?, user_id, now(), reused])?;
        let v = tx.last_insert_rowid();
        {
            let mut q = tx.prepare("INSERT INTO version_files VALUES(?,?,?,?,?,?)")?;
            for (i, f) in files.iter().enumerate() { q.execute(params![v, i as i64, f.path, f.size as i64, f.exec, f.hashes])?; }
        }
        mark_done(&tx, id, g, v)?;
        crate::games::reindex(&tx, g)?;
        tx.commit()?;
        Ok((g, v, fresh, false))
    };
    let mut commit = commit;
    commit().inspect_err(|_| { let _ = std::fs::rename(app.cfg.library.join(&root), &dir); })
}

/// Keeps the upload's result, drops its pieces.
fn mark_done(tx: &rusqlite::Transaction, id: &str, g: i64, v: i64) -> Res<()> {
    tx.execute("UPDATE uploads SET done_game=?, done_version=?, updated_at=? WHERE id=?", params![g, v, now(), id])?;
    tx.execute("DELETE FROM upload_chunks WHERE upload_id=?", [id])?;
    tx.execute("DELETE FROM upload_files WHERE upload_id=?", [id])?;
    Ok(())
}

pub async fn cancel(State(app): State<App>, u: User, Path(id): Path<String>) -> Res<Json<Value>> {
    owned(&app, &u, &id)?;
    if app.finishing.lock().contains(&id) { return Err(AppError::conflict("This upload is being finished.")); }
    app.db.get().execute("DELETE FROM uploads WHERE id=?", [&id])?;
    let dir = staging(&app, &id);
    tokio::task::spawn_blocking(move || std::fs::remove_dir_all(dir)).await?.ok();
    Ok(Json(json!({"ok": true})))
}

/// Removes staging folders that no upload owns, and uploads untouched for 30 days.
pub fn sweep(app: &App) {
    let keep: HashSet<String> = {
        let db = app.db.get();
        let _ = db.execute("DELETE FROM uploads WHERE updated_at < ?", [now() - 30 * 86400]);
        let Ok(mut q) = db.prepare("SELECT id FROM uploads") else { return };
        let Ok(r) = q.query_map([], |r| r.get(0)) else { return };
        r.flatten().collect()
    };
    for e in std::fs::read_dir(app.cfg.library.join(".incoming")).into_iter().flatten().flatten() {
        let n = e.file_name().to_string_lossy().into_owned();
        if !keep.contains(&n) && !app.finishing.lock().contains(&n) { let _ = std::fs::remove_dir_all(e.path()); }
    }
}
