//! Cloud saves. Each person has save sets: one per game, or a named folder (a memory card folder, say),
//! or a PC game backed up by Ludusavi. A set holds revisions, each a ZIP of the files a device sent.
//! The newest one a device pushed is the head; older ones stay so any of them can be brought back.

use crate::{auth::User, db::now, error::{AppError, Res, J}, App};
use axum::{extract::{Path, State}, http::{header, StatusCode}, response::IntoResponse, Json};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::path::PathBuf;

/// Revisions kept per set, besides the head.
pub const KEEP: i64 = 10;
pub const MAX_BYTES: usize = 128 << 20;
const MAX_FILES: usize = 20_000;

fn dir(app: &App, set: i64) -> PathBuf { app.cfg.data.join("saves").join(set.to_string()) }
fn blob(app: &App, set: i64, rev: i64) -> PathBuf { dir(app, set).join(format!("{rev}.zip")) }

const SET_COLS: &str = "s.id,s.kind,s.game_id,s.name,COALESCE(g.title,s.name),s.head,r.digest,r.size,r.files,r.device,r.created_at,s.updated_at,(SELECT COUNT(*) FROM save_revs x WHERE x.set_id=s.id)";
const SET_FROM: &str = "FROM save_sets s LEFT JOIN games g ON g.id=s.game_id LEFT JOIN save_revs r ON r.id=s.head";
fn set_row(r: &rusqlite::Row) -> rusqlite::Result<Value> {
    Ok(json!({"id": r.get::<_, i64>(0)?, "kind": r.get::<_, String>(1)?, "game_id": r.get::<_, Option<i64>>(2)?, "name": r.get::<_, String>(3)?, "title": r.get::<_, String>(4)?,
        "head": r.get::<_, Option<i64>>(5)?, "digest": r.get::<_, Option<String>>(6)?, "size": r.get::<_, Option<i64>>(7)?.unwrap_or(0), "files": r.get::<_, Option<i64>>(8)?.unwrap_or(0),
        "device": r.get::<_, Option<String>>(9)?, "saved_at": r.get::<_, Option<i64>>(10)?, "updated_at": r.get::<_, i64>(11)?, "revisions": r.get::<_, i64>(12)?}))
}
fn one_set(db: &Connection, u: &User, id: i64) -> Res<Value> {
    db.query_row(&format!("SELECT {SET_COLS} {SET_FROM} WHERE s.id=? AND s.user_id=?"), params![id, u.id], set_row).optional()?
        .ok_or_else(|| AppError::not_found("That save set"))
}

pub async fn list(State(app): State<App>, u: User) -> Res<Json<Value>> {
    let db = app.db.get();
    let v = db.prepare(&format!("SELECT {SET_COLS} {SET_FROM} WHERE s.user_id=? ORDER BY s.updated_at DESC"))?
        .query_map([u.id], set_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"sets": v})))
}

#[derive(Deserialize)]
pub struct NewSet { kind: String, #[serde(default)] name: String, game_id: Option<i64> }

/// Makes a set, or returns the one that already has that game or name.
pub async fn create(State(app): State<App>, u: User, J(b): J<NewSet>) -> Res<Json<Value>> {
    let db = app.db.get();
    let id = match b.kind.as_str() {
        "game" => {
            let g = b.game_id.ok_or_else(|| AppError::bad("Say which game."))?;
            crate::games::visible(&db, &u, g)?;
            let title: String = db.query_row("SELECT title FROM games WHERE id=?", [g], |r| r.get(0))?;
            db.execute("INSERT INTO save_sets(user_id,kind,game_id,name,created_at,updated_at) VALUES(?,'game',?,?,?,?) ON CONFLICT DO NOTHING", params![u.id, g, title, now(), now()])?;
            db.query_row("SELECT id FROM save_sets WHERE user_id=? AND kind='game' AND game_id=?", params![u.id, g], |r| r.get(0))?
        }
        "folder" | "ludusavi" => {
            let name = b.name.trim();
            if name.is_empty() || name.chars().count() > 120 { return Err(AppError::bad("Give the set a name of up to 120 characters.")); }
            db.execute("INSERT INTO save_sets(user_id,kind,name,created_at,updated_at) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING", params![u.id, b.kind, name, now(), now()])?;
            db.query_row("SELECT id FROM save_sets WHERE user_id=? AND kind=? AND name=? COLLATE NOCASE", params![u.id, b.kind, name], |r| r.get(0))?
        }
        _ => return Err(AppError::bad("A set is for a game, a folder or a Ludusavi game.")),
    };
    Ok(Json(one_set(&db, &u, id)?))
}

#[derive(Deserialize)]
pub struct Plan { #[serde(default)] games: Vec<i64> }

/// What a device needs for one sync pass: for each game it has, the file names its saves are named after,
/// and the set if there is one; and every folder and Ludusavi set.
pub async fn plan(State(app): State<App>, u: User, J(b): J<Plan>) -> Res<Json<Value>> {
    let db = app.db.get();
    let mut games = serde_json::Map::new();
    for g in b.games.iter().take(5000) {
        let Some(title) = db.query_row("SELECT title FROM games WHERE id=?", [g], |r| r.get::<_, String>(0)).optional()? else { continue };
        let mut names: Vec<String> = vec![];
        let mut q = db.prepare_cached("SELECT f.path FROM version_files f JOIN versions v ON v.id=f.version_id WHERE v.game_id=? ORDER BY v.created_at DESC")?;
        for p in q.query_map([g], |r| r.get::<_, String>(0))? {
            let p = p?;
            let file = p.rsplit('/').next().unwrap_or(&p);
            let stem = file.rsplit_once('.').map(|x| x.0).unwrap_or(file).to_string();
            if !stem.is_empty() && !names.contains(&stem) && names.len() < 50 { names.push(stem); }
        }
        let set = db.query_row(&format!("SELECT {SET_COLS} {SET_FROM} WHERE s.user_id=? AND s.kind='game' AND s.game_id=?"), params![u.id, g], set_row).optional()?;
        games.insert(g.to_string(), json!({"title": title, "names": names, "set": set}));
    }
    let sets = db.prepare(&format!("SELECT {SET_COLS} {SET_FROM} WHERE s.user_id=? AND s.kind<>'game' ORDER BY s.name"))?
        .query_map([u.id], set_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"games": games, "sets": sets})))
}

pub async fn get(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let db = app.db.get();
    let mut set = one_set(&db, &u, id)?;
    let head = set["head"].as_i64();
    let revs = db.prepare("SELECT id,size,files,digest,device,note,created_at FROM save_revs WHERE set_id=? ORDER BY id DESC")?
        .query_map([id], |r| Ok(json!({"id": r.get::<_, i64>(0)?, "size": r.get::<_, i64>(1)?, "files": r.get::<_, i64>(2)?, "digest": r.get::<_, String>(3)?,
            "device": r.get::<_, String>(4)?, "note": r.get::<_, String>(5)?, "created_at": r.get::<_, i64>(6)?, "head": Some(r.get::<_, i64>(0)?) == head})))?
        .collect::<Result<Vec<_>, _>>()?;
    set["list"] = Value::Array(revs);
    Ok(Json(set))
}

pub async fn delete(State(app): State<App>, u: User, Path(id): Path<i64>) -> Res<Json<Value>> {
    let n = app.db.get().execute("DELETE FROM save_sets WHERE id=? AND user_id=?", params![id, u.id])?;
    if n == 0 { return Err(AppError::not_found("That save set")); }
    let _ = std::fs::remove_dir_all(dir(&app, id));
    Ok(Json(json!({})))
}

#[derive(Deserialize)]
pub struct SaveFile { path: String, data: String }
#[derive(Deserialize)]
pub struct Push {
    /// The revision the device last had. Pushing over a newer one is refused unless mode says otherwise.
    base: Option<i64>,
    digest: String,
    #[serde(default)]
    device: String,
    files: Vec<SaveFile>,
    /// normal, force (replace the head even if it moved) or aside (keep it without making it the head).
    #[serde(default)]
    mode: String,
}

/// A relative path with forward slashes, nothing that climbs out, nothing absolute.
pub fn clean_path(p: &str) -> Option<String> {
    let p = p.replace('\\', "/");
    if p.starts_with('/') || p.contains(':') { return None; }
    let parts: Vec<&str> = p.split('/').filter(|s| !s.is_empty() && *s != ".").collect();
    if parts.is_empty() || parts.iter().any(|s| *s == ".." || s.chars().any(|c| c.is_control())) { return None; }
    Some(parts.join("/"))
}

pub async fn push(State(app): State<App>, u: User, Path(id): Path<i64>, J(b): J<Push>) -> Res<Json<Value>> {
    let set = one_set(&app.db.get(), &u, id)?;
    let head = set["head"].as_i64();
    if b.mode != "force" && b.mode != "aside" && head.is_some() && b.base != head {
        return Err(AppError::new(StatusCode::CONFLICT, "save_conflict", "Another device saved newer files to this set."));
    }
    if b.files.len() > MAX_FILES { return Err(AppError::bad("That's too many files for one save set.")); }
    if b.digest.len() > 128 { return Err(AppError::bad("That digest is too long.")); }
    let mut files: Vec<(String, Vec<u8>)> = Vec::with_capacity(b.files.len());
    let mut total = 0usize;
    for f in b.files {
        let p = clean_path(&f.path).ok_or_else(|| AppError::bad(format!("{} isn't a usable file path.", f.path)))?;
        let d = B64.decode(f.data.as_bytes()).map_err(|_| AppError::bad(format!("{p} isn't valid base64.")))?;
        total += d.len();
        if total > MAX_BYTES { return Err(AppError::bad("Saves larger than 128 MB can't be kept.")); }
        if files.iter().any(|x| x.0.eq_ignore_ascii_case(&p)) { return Err(AppError::bad(format!("{p} is in the list twice."))); }
        files.push((p, d));
    }
    let device: String = b.device.trim().chars().take(80).collect();
    let rev = {
        let db = app.db.get();
        db.execute("INSERT INTO save_revs(set_id,size,files,digest,device,note,created_at) VALUES(?,?,?,?,?,?,?)",
            params![id, total as i64, files.len() as i64, b.digest, device, if b.mode == "aside" { "aside" } else { "" }, now()])?;
        db.last_insert_rowid()
    };
    let path = blob(&app, id, rev);
    let written = tokio::task::spawn_blocking(move || -> std::io::Result<()> {
        std::fs::create_dir_all(path.parent().unwrap())?;
        let tmp = path.with_extension("part");
        let mut z = zip::ZipWriter::new(std::fs::File::create(&tmp)?);
        let o = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated).large_file(total > (1 << 30));
        for (p, d) in &files { z.start_file(p.as_str(), o)?; z.write_all(d)?; }
        z.finish()?.sync_all()?;
        std::fs::rename(tmp, path)
    }).await?;
    if let Err(e) = written {
        app.db.get().execute("DELETE FROM save_revs WHERE id=?", [rev])?;
        return Err(e.into());
    }
    {
        let mut db = app.db.get();
        let tx = db.transaction()?;
        if b.mode != "aside" {
            // Checked again: another device may have pushed while this one was being written.
            let now_head: Option<i64> = tx.query_row("SELECT head FROM save_sets WHERE id=?", [id], |r| r.get(0))?;
            if b.mode != "force" && now_head != head {
                tx.execute("DELETE FROM save_revs WHERE id=?", [rev])?;
                tx.commit()?;
                let _ = std::fs::remove_file(blob(&app, id, rev));
                return Err(AppError::new(StatusCode::CONFLICT, "save_conflict", "Another device saved newer files to this set."));
            }
            tx.execute("UPDATE save_sets SET head=?, updated_at=? WHERE id=?", params![rev, now(), id])?;
        }
        tx.commit()?;
    }
    prune(&app, id)?;
    let db = app.db.get();
    Ok(Json(json!({"rev": rev, "set": one_set(&db, &u, id)?})))
}

/// Drops the oldest revisions past KEEP. The head always stays.
fn prune(app: &App, set: i64) -> Res<()> {
    let old: Vec<i64> = {
        let db = app.db.get();
        let v = db.prepare("SELECT id FROM save_revs WHERE set_id=?1 AND id IS NOT (SELECT head FROM save_sets WHERE id=?1) ORDER BY id DESC LIMIT -1 OFFSET ?2")?
            .query_map(params![set, KEEP], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
        for r in &v { db.execute("DELETE FROM save_revs WHERE id=?", [r])?; }
        v
    };
    for r in old { let _ = std::fs::remove_file(blob(app, set, r)); }
    Ok(())
}

fn rev_of(db: &Connection, u: &User, rev: i64) -> Res<(i64, String)> {
    db.query_row("SELECT r.set_id,s.name FROM save_revs r JOIN save_sets s ON s.id=r.set_id WHERE r.id=? AND s.user_id=?", params![rev, u.id], |r| Ok((r.get(0)?, r.get(1)?)))
        .optional()?.ok_or_else(|| AppError::not_found("That save"))
}

pub fn read_zip(path: &std::path::Path) -> anyhow::Result<Vec<(String, Vec<u8>)>> {
    let mut z = zip::ZipArchive::new(std::fs::File::open(path)?)?;
    let mut out = vec![];
    for i in 0..z.len() {
        let mut f = z.by_index(i)?;
        if f.is_dir() { continue; }
        let mut d = Vec::with_capacity(f.size() as usize);
        f.read_to_end(&mut d)?;
        out.push((f.name().to_string(), d));
    }
    Ok(out)
}

/// A revision's files, for a device to write.
pub async fn files(State(app): State<App>, u: User, Path(rev): Path<i64>) -> Res<Json<Value>> {
    let (set, _) = rev_of(&app.db.get(), &u, rev)?;
    let digest: String = app.db.get().query_row("SELECT digest FROM save_revs WHERE id=?", [rev], |r| r.get(0))?;
    let path = blob(&app, set, rev);
    let l = tokio::task::spawn_blocking(move || read_zip(&path)).await??;
    Ok(Json(json!({"rev": rev, "digest": digest, "files": l.into_iter().map(|(p, d)| json!({"path": p, "data": B64.encode(d)})).collect::<Vec<_>>()})))
}

pub async fn zip(State(app): State<App>, u: User, Path(rev): Path<i64>) -> Res<impl IntoResponse> {
    let (set, name) = rev_of(&app.db.get(), &u, rev)?;
    let data = tokio::fs::read(blob(&app, set, rev)).await?;
    let file: String = name.chars().map(|c| if c.is_alphanumeric() || " -_.()".contains(c) { c } else { '_' }).collect();
    Ok(([(header::CONTENT_TYPE, "application/zip".to_string()), (header::CONTENT_DISPOSITION, format!("attachment; filename=\"{} saves.zip\"", file.trim()))], data))
}

/// Brings back an older revision by copying it as the newest, so devices pick it up on their next sync.
pub async fn restore(State(app): State<App>, u: User, Path(rev): Path<i64>) -> Res<Json<Value>> {
    let (set, _) = rev_of(&app.db.get(), &u, rev)?;
    let (size, files, digest, at): (i64, i64, String, i64) = app.db.get().query_row("SELECT size,files,digest,created_at FROM save_revs WHERE id=?", [rev], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?;
    let new = {
        let db = app.db.get();
        db.execute("INSERT INTO save_revs(set_id,size,files,digest,device,note,created_at) VALUES(?,?,?,?,'',?,?)", params![set, size, files, digest, format!("restored:{at}"), now()])?;
        db.last_insert_rowid()
    };
    if let Err(e) = tokio::fs::copy(blob(&app, set, rev), blob(&app, set, new)).await {
        app.db.get().execute("DELETE FROM save_revs WHERE id=?", [new])?;
        return Err(e.into());
    }
    app.db.get().execute("UPDATE save_sets SET head=?, updated_at=? WHERE id=?", params![new, now(), set])?;
    prune(&app, set)?;
    let db = app.db.get();
    Ok(Json(json!({"rev": new, "set": one_set(&db, &u, set)?})))
}

#[cfg(test)]
mod tests {
    use super::clean_path;
    #[test]
    fn paths_stay_inside() {
        assert_eq!(clean_path("saves/mGBA/Pocket Comet.srm").as_deref(), Some("saves/mGBA/Pocket Comet.srm"));
        assert_eq!(clean_path(r"Mcd001.ps2").as_deref(), Some("Mcd001.ps2"));
        assert_eq!(clean_path(r"a\b/./c").as_deref(), Some("a/b/c"));
        assert_eq!(clean_path("../x"), None);
        assert_eq!(clean_path("/etc/passwd"), None);
        assert_eq!(clean_path("C:/x"), None);
        assert_eq!(clean_path(""), None);
    }
}
