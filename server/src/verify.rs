//! Checks uploaded games against the No-Intro and Redump lists, which name every known good copy of
//! a cartridge or disc by its checksums. A match means the files are a clean, unaltered dump.
//!
//! The lists come from the libretro database on GitHub, for the systems in the archive, and an admin
//! can add official No-Intro or Redump files too. Files are read once in the background; the same
//! reading also produces the checksums RetroAchievements identifies games by.
use crate::{
    auth::{hex, Role, User},
    db::now,
    error::{AppError, Res},
    meta::names::{self, platform_info},
    App,
};
use axum::{body::Bytes, extract::State, Json};
use md5::{Digest, Md5};
use regex::Regex;
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use sha1::Sha1;
use std::{
    collections::HashMap,
    io::Read,
    path::Path,
    sync::LazyLock,
    time::Duration,
};

/// Files bigger than this aren't read; no cartridge or CD comes close, and DVDs fit.
const HASH_LIMIT: u64 = 9 << 30;
const SOURCES: &[&str] = &["no-intro", "redump"];
/// Lists are fetched again after this long.
const STALE: i64 = 14 * 86400;
/// Packed formats that the lists don't describe, so they can't be checked.
const PACKED: &[&str] = &["chd", "rvz", "gcz", "wbfs", "cso", "nsp", "xci", "nsz", "xcz", "pbp", "wua", "wux", "7z", "rar", "ecm", "zso", "wia"];
const DISC_FILES: &[&str] = &["bin", "iso", "img", "gdi", "raw"];
/// Systems whose lists are too unlike game files to match (MAME sets, DOS collections).
const SKIP: &[&str] = &["MAME", "DOS", ""];

/// Whether a file is a game image that has to match for the whole upload to count as verified.
fn counts(p: &str) -> bool {
    let e = names::ext(p);
    names::ROMS.iter().any(|r| r.0 == e) || DISC_FILES.contains(&e.as_str())
}

#[derive(Default, Debug, Clone, PartialEq)]
pub struct Sums { pub size: u64, pub crc: String, pub md5: String, pub sha1: String }

/// The checksums of a file as it is, and of its game data alone when the file starts with a header
/// that the lists (and RetroAchievements) leave out, or holds a Nintendo 64 game in a swapped byte order.
#[derive(Default, Debug, Clone)]
pub struct Hashes { pub whole: Sums, pub bare: Option<Sums>, pub ra_md5: Option<String> }

struct Acc { size: u64, crc: crc32fast::Hasher, md5: Md5, sha1: Sha1 }
impl Acc {
    fn new() -> Self { Self { size: 0, crc: crc32fast::Hasher::new(), md5: Md5::new(), sha1: Sha1::new() } }
    fn add(&mut self, b: &[u8]) { self.size += b.len() as u64; self.crc.update(b); self.md5.update(b); self.sha1.update(b); }
    fn done(self) -> Sums { Sums { size: self.size, crc: format!("{:08X}", self.crc.finalize()), md5: hex(&self.md5.finalize()).to_uppercase(), sha1: hex(&self.sha1.finalize()).to_uppercase() } }
}

/// What to do with a file's first bytes before hashing its game data.
#[derive(Clone, Copy, PartialEq, Debug)]
enum Fix { None, Skip(usize), V64, N64 }

fn fix_for(platform: &str, head: &[u8], size: u64) -> Fix {
    match platform {
        "NES" if head.starts_with(b"NES\x1a") => Fix::Skip(16),
        "Famicom Disk System" if head.starts_with(b"FDS\x1a") => Fix::Skip(16),
        "Atari Lynx" if head.starts_with(b"LYNX\0") => Fix::Skip(64),
        "Atari 7800" if head.get(1..10) == Some(b"ATARI7800") => Fix::Skip(128),
        "SNES" if size % 8192 == 512 => Fix::Skip(512),
        "TurboGrafx-16" if size % 131072 == 512 => Fix::Skip(512),
        "Nintendo 64" if head.starts_with(&[0x37, 0x80]) => Fix::V64,
        "Nintendo 64" if head.starts_with(&[0x40, 0x12]) => Fix::N64,
        _ => Fix::None,
    }
}

/// RetroAchievements identifies these systems by the MD5 of the game data. Discs and a few others
/// use rules of their own, and are matched by title instead.
fn ra_simple(platform: &str) -> bool {
    !matches!(platform, "PlayStation" | "PlayStation 2" | "PlayStation Portable" | "Sega CD" | "Saturn" | "Dreamcast" | "GameCube" | "Wii" | "Wii U" | "Nintendo DS" | "Nintendo 3DS"
        | "Neo Geo CD" | "3DO" | "Arcade" | "DOS" | "Xbox" | "Amiga" | "Commodore 64" | "PC (Windows)" | "Linux" | "macOS" | "Android")
}

pub fn hash(mut r: impl Read, platform: &str, size: u64) -> std::io::Result<Hashes> {
    let mut whole = Acc::new();
    let mut bare = Acc::new();
    let mut buf = vec![0u8; 1 << 20];
    let mut fix: Option<Fix> = None;
    let mut first = true;
    loop {
        // Fill whole blocks so byte swapping never splits a word.
        let mut n = 0;
        while n < buf.len() { let k = r.read(&mut buf[n..])?; if k == 0 { break; } n += k; }
        if n == 0 { break; }
        let b = &mut buf[..n];
        whole.add(b);
        let f = *fix.get_or_insert_with(|| fix_for(platform, b, size));
        match f {
            Fix::None => {}
            Fix::Skip(k) => bare.add(if first { &b[k.min(b.len())..] } else { b }),
            Fix::V64 => { for w in b.chunks_exact_mut(2) { w.swap(0, 1); } bare.add(b); }
            Fix::N64 => { for w in b.chunks_exact_mut(4) { w.reverse(); } bare.add(b); }
        }
        first = false;
        if n < buf.len() { break; }
    }
    let whole = whole.done();
    let bare = (fix.is_some_and(|f| f != Fix::None)).then(|| bare.done());
    let ra_md5 = ra_simple(platform).then(|| bare.as_ref().unwrap_or(&whole).md5.to_lowercase());
    Ok(Hashes { whole, bare, ra_md5 })
}

// ---- Reading the lists ----

pub struct DatRom { pub game: String, pub name: String, pub size: u64, pub crc: String, pub sha1: String }
pub struct Dat { pub name: String, pub version: String, pub roms: Vec<DatRom> }

static XML_GAME: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?s)<(?:game|machine)\s[^>]*?name="([^"]*)"[^>]*>(.*?)</(?:game|machine)>"#).unwrap());
static XML_ROM: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"<rom\s([^>]*?)/?>"#).unwrap());
static XML_ATTR: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(\w+)="([^"]*)""#).unwrap());
static XML_HEAD: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"(?s)<header>.*?<name>([^<]*)</name>(?:.*?<version>([^<]*)</version>)?"#).unwrap());

fn unxml(s: &str) -> String { s.replace("&amp;", "&").replace("&apos;", "'").replace("&quot;", "\"").replace("&lt;", "<").replace("&gt;", ">") }

/// Reads a list in either the Logiqx XML form (No-Intro and Redump downloads) or the clrmamepro
/// form (the libretro database).
pub fn parse_dat(text: &str) -> Option<Dat> {
    let t = text.trim_start_matches('\u{feff}').trim_start();
    if t.starts_with('<') {
        let h = XML_HEAD.captures(t)?;
        let roms = XML_GAME.captures_iter(t).flat_map(|g| {
            let game = unxml(&g[1]);
            XML_ROM.captures_iter(&g[2]).filter_map(|r| {
                let a: HashMap<String, String> = XML_ATTR.captures_iter(&r[1]).map(|c| (c[1].to_string(), unxml(&c[2]))).collect();
                Some(DatRom { game: game.clone(), name: a.get("name")?.clone(), size: a.get("size")?.parse().ok()?, crc: a.get("crc").map(|c| c.to_uppercase()).unwrap_or_default(), sha1: a.get("sha1").map(|c| c.to_uppercase()).unwrap_or_default() })
            }).collect::<Vec<_>>()
        }).collect();
        return Some(Dat { name: unxml(&h[1]), version: h.get(2).map(|v| v.as_str().to_string()).unwrap_or_default(), roms });
    }
    // clrmamepro: words, quoted strings and brackets.
    let mut toks = vec![];
    let mut it = t.char_indices().peekable();
    while let Some((i, c)) = it.next() {
        match c {
            '(' | ')' => toks.push(c.to_string()),
            '"' => { let mut s = String::new(); for (_, d) in it.by_ref() { if d == '"' { break; } s.push(d); } toks.push(s); }
            c if c.is_whitespace() => {}
            _ => { let mut s = c.to_string(); while let Some(&(_, d)) = it.peek() { if d.is_whitespace() || d == '(' || d == ')' { break; } s.push(d); it.next(); } let _ = i; toks.push(s); }
        }
    }
    let (mut name, mut version, mut roms) = (String::new(), String::new(), vec![]);
    let mut i = 0;
    let block = |i: &mut usize| -> Vec<String> {
        // The tokens of one bracketed block, flattened one level.
        let mut depth = 0; let mut out = vec![];
        while *i < toks.len() { let x = &toks[*i]; *i += 1; if x == "(" { depth += 1; if depth > 1 { out.push(x.clone()); } } else if x == ")" { depth -= 1; if depth == 0 { break; } out.push(x.clone()); } else { out.push(x.clone()); } }
        out
    };
    while i < toks.len() {
        let kind = toks[i].clone(); i += 1;
        if i >= toks.len() || toks[i] != "(" { continue; }
        let b = block(&mut i);
        let field = |k: &str| b.windows(2).find(|w| w[0] == k).map(|w| w[1].clone());
        match kind.as_str() {
            "clrmamepro" => { name = field("name").unwrap_or_default(); version = field("version").unwrap_or_default(); }
            "game" | "machine" => {
                let game = field("name").unwrap_or_default();
                let mut j = 0;
                while j < b.len() {
                    if b[j] == "rom" && b.get(j + 1).map(String::as_str) == Some("(") {
                        let end = b[j + 2..].iter().position(|x| x == ")").map_or(b.len(), |p| j + 2 + p);
                        let r = &b[j + 2..end];
                        let get = |k: &str| r.windows(2).find(|w| w[0] == k).map(|w| w[1].clone());
                        if let (Some(n), Some(s)) = (get("name"), get("size").and_then(|s| s.parse().ok())) {
                            roms.push(DatRom { game: game.clone(), name: n, size: s, crc: get("crc").unwrap_or_default().to_uppercase(), sha1: get("sha1").unwrap_or_default().to_uppercase() });
                        }
                        j = end;
                    }
                    j += 1;
                }
            }
            _ => {}
        }
    }
    (!name.is_empty() || !roms.is_empty()).then_some(Dat { name, version, roms })
}

/// The libretro system a list belongs to, from the name in its header.
pub fn system_of_list(name: &str) -> Option<&'static str> {
    let n = Regex::new(r"\s*\(.*$").unwrap().replace(name, "").trim().to_lowercase();
    names::ROMS.iter().chain(names::DISC).map(|p| p.2).filter(|s| !s.is_empty()).find(|s| s.to_lowercase() == n)
}

pub fn store_dat(db: &mut Connection, system: &str, source: &str, d: &Dat) -> Res<usize> {
    let tx = db.transaction()?;
    tx.execute("DELETE FROM dat_roms WHERE system=? AND source=?", params![system, source])?;
    {
        let mut q = tx.prepare("INSERT INTO dat_roms VALUES(?,?,?,?,?,?,?)")?;
        for r in &d.roms { q.execute(params![system, source, r.game, r.name, r.size as i64, r.crc, r.sha1])?; }
    }
    tx.execute("INSERT INTO dat_sets VALUES(?,?,?,?,?) ON CONFLICT(system,source) DO UPDATE SET version=excluded.version,entries=excluded.entries,fetched_at=excluded.fetched_at", params![system, source, d.version, d.roms.len() as i64, now()])?;
    // Everything on this system is checked again against the new list.
    for p in platforms_of(system) { tx.execute("DELETE FROM version_checks WHERE version_id IN (SELECT v.id FROM versions v JOIN games g ON g.id=v.game_id WHERE g.platform=?)", [p])?; }
    tx.commit()?;
    Ok(d.roms.len())
}

fn platforms_of(system: &str) -> Vec<&'static str> { names::ROMS.iter().chain(names::DISC).filter(|p| p.2 == system).map(|p| p.1).collect() }

/// Fetches the libretro lists for a system, unless they're fresh. Missing lists are remembered too,
/// so they aren't asked for again until they're stale.
async fn ensure(app: &App, system: &str, force: bool) {
    if SKIP.contains(&system) || cfg!(test) { return; }
    for src in SOURCES {
        let fresh: bool = app.db.get().query_row("SELECT fetched_at>? FROM dat_sets WHERE system=? AND source=?", params![now() - STALE, system, src], |r| r.get(0)).optional().ok().flatten().unwrap_or(false);
        if fresh && !force { continue; }
        let url = format!("https://raw.githubusercontent.com/libretro/libretro-database/master/metadat/{src}/{}.dat", percent_encoding::utf8_percent_encode(system, percent_encoding::NON_ALPHANUMERIC));
        let got = async { let r = app.providers().http.get(&url).timeout(Duration::from_secs(120)).send().await?; if r.status() == 404 { return Ok(None); } Ok::<_, anyhow::Error>(Some(r.error_for_status()?.text().await?)) }.await;
        match got {
            Ok(Some(t)) => match tokio::task::spawn_blocking(move || parse_dat(&t)).await.ok().flatten() {
                Some(d) => { let mut db = app.db.get(); if let Err(e) = store_dat(&mut db, system, src, &d) { tracing::warn!("saving the {src} list for {system}: {e:?}"); } }
                None => tracing::warn!("the {src} list for {system} couldn't be read"),
            },
            Ok(None) => { let _ = app.db.get().execute("INSERT INTO dat_sets VALUES(?,?,'',0,?) ON CONFLICT(system,source) DO UPDATE SET fetched_at=excluded.fetched_at", params![system, src, now()]); }
            Err(e) => tracing::info!("couldn't fetch the {src} list for {system}: {e:#}"),
        }
    }
}

// ---- Reading files and checking them ----

struct Row { idx: i64, inner: String, h: Hashes }

/// Reads every game file of a version, opening ZIP files to read the game inside.
fn hash_version(root: &Path, files: &[(i64, String, u64)], platform: &str) -> Vec<Row> {
    let mut out = vec![];
    for (idx, path, size) in files {
        let e = names::ext(path);
        if *size > HASH_LIMIT { continue; }
        if e == "zip" {
            let Some(mut z) = std::fs::File::open(root.join(path)).ok().and_then(|f| zip::ZipArchive::new(f).ok()) else { continue };
            for i in 0..z.len() {
                let Ok(f) = z.by_index(i) else { continue };
                let n = f.name().to_string();
                if f.is_dir() || !counts(&n) || f.size() > HASH_LIMIT { continue; }
                let sz = f.size();
                if let Ok(h) = hash(f, platform, sz) { out.push(Row { idx: *idx, inner: n, h }); }
            }
        } else if counts(path) || e == "cue" {
            if let Ok(h) = std::fs::File::open(root.join(path)).and_then(|f| hash(std::io::BufReader::new(f), platform, *size)) { out.push(Row { idx: *idx, inner: String::new(), h }); }
        }
    }
    out
}

fn lookup(db: &Connection, system: &str, s: &Sums) -> Res<Option<(String, String)>> {
    let by_sha = db.prepare_cached("SELECT game,source FROM dat_roms WHERE system=? AND sha1=? LIMIT 1")?.query_row(params![system, s.sha1], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
    if by_sha.is_some() { return Ok(by_sha); }
    // Some lists carry only CRC32 and size.
    Ok(db.prepare_cached("SELECT game,source FROM dat_roms WHERE system=? AND crc=? AND size=? LIMIT 1")?.query_row(params![system, s.crc, s.size as i64], |r| Ok((r.get(0)?, r.get(1)?))).optional()?)
}

/// Decides a version's state from its stored checksums and the lists.
pub fn check(db: &Connection, version: i64) -> Res<()> {
    let platform: String = db.query_row("SELECT g.platform FROM versions v JOIN games g ON g.id=v.game_id WHERE v.id=?", [version], |r| r.get(0))?;
    let system = platform_info(&platform).map(|x| x.0).unwrap_or("");
    let files: Vec<String> = db.prepare_cached("SELECT path FROM version_files WHERE version_id=?")?.query_map([version], |r| r.get(0))?.collect::<Result<_, _>>()?;
    let sums: Vec<(String, Sums, Option<Sums>)> = db.prepare_cached("SELECT f.path,h.inner,h.size,h.crc,h.md5,h.sha1,h.bare FROM file_hashes h JOIN version_files f ON f.version_id=h.version_id AND f.idx=h.idx WHERE h.version_id=?")?
        .query_map([version], |r| {
            let bare: Option<String> = r.get(6)?;
            let path: String = r.get(0)?; let inner: String = r.get(1)?;
            Ok((if inner.is_empty() { path } else { inner }, Sums { size: r.get::<_, i64>(2)? as u64, crc: r.get(3)?, md5: r.get(4)?, sha1: r.get(5)? }, bare.and_then(|b| serde_json::from_str::<Vec<String>>(&b).ok()).and_then(|b| Some(Sums { size: b.first()?.parse().ok()?, crc: b.get(1)?.clone(), md5: b.get(2)?.clone(), sha1: b.get(3)?.clone() }))))
        })?.collect::<Result<_, _>>()?;
    let has_list: bool = !SKIP.contains(&system) && db.query_row("SELECT EXISTS(SELECT 1 FROM dat_sets WHERE system=? AND entries>0)", [system], |r| r.get(0))?;
    let packed = files.iter().any(|f| PACKED.contains(&names::ext(f).as_str()));
    let (mut matched, mut total, mut name, mut source) = (0, 0, String::new(), String::new());
    for (p, s, b) in &sums {
        let optional = names::ext(p) == "cue";
        let hit = if has_list { match lookup(db, system, s)? { Some(x) => Some(x), None => match b { Some(b) => lookup(db, system, b)?, None => None } } } else { None };
        if !optional { total += 1; }
        if let Some((g, src)) = hit { if !optional { matched += 1; } if name.is_empty() { (name, source) = (g, src); } }
    }
    let state = if total == 0 { if packed && !SKIP.contains(&system) { "packed" } else { "none" } }
        else if !has_list { "unknown" } else if matched == total { "verified" } else if matched > 0 { "partial" } else { "unmatched" };
    db.execute("INSERT INTO version_checks(version_id,state,system,source,name,matched,total,checked_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(version_id) DO UPDATE SET state=excluded.state,system=excluded.system,source=excluded.source,name=excluded.name,matched=excluded.matched,total=excluded.total,checked_at=excluded.checked_at",
        params![version, state, system, source, name, matched, total, now()])?;
    Ok(())
}

/// Background work: read new uploads, fetch lists they need, and check them.
pub async fn run(app: App) {
    loop { if step(&app).await == 0 { tokio::time::sleep(Duration::from_secs(30)).await; } }
}

/// Reads and checks up to 20 versions that haven't been checked. Returns how many it did.
pub async fn step(app: &App) -> usize {
    let app = app.clone();
    {
        let todo: Vec<(i64, String, String)> = {
            let db = app.db.get();
            let v = db.prepare("SELECT v.id,v.root,g.platform FROM versions v JOIN games g ON g.id=v.game_id LEFT JOIN version_checks c ON c.version_id=v.id WHERE c.version_id IS NULL ORDER BY v.id LIMIT 20")
                .and_then(|mut q| q.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<Result<Vec<_>, _>>()).unwrap_or_default();
            v
        };
        let n = todo.len();
        for (vid, root, platform) in todo {
            let system = platform_info(&platform).map(|x| x.0).unwrap_or("");
            let hashed: bool = app.db.get().query_row("SELECT EXISTS(SELECT 1 FROM file_hashes WHERE version_id=?) OR EXISTS(SELECT 1 FROM version_hashed WHERE version_id=?)", [vid, vid], |r| r.get(0)).unwrap_or(false);
            // PC games and the like have nothing to check, and aren't read.
            if !hashed && !system.is_empty() {
                let files: Vec<(i64, String, u64)> = app.db.get().prepare("SELECT idx,path,size FROM version_files WHERE version_id=?")
                    .and_then(|mut q| q.query_map([vid], |r| Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? as u64)))?.collect::<Result<Vec<_>, _>>()).unwrap_or_default();
                let dir = app.cfg.library.join(&root);
                let p = platform.clone();
                let rows = tokio::task::spawn_blocking(move || hash_version(&dir, &files, &p)).await.unwrap_or_default();
                let mut db = app.db.get();
                if let Ok(tx) = db.transaction() {
                    for r in &rows {
                        let bare = r.h.bare.as_ref().map(|b| json!([b.size.to_string(), b.crc, b.md5, b.sha1]).to_string());
                        let _ = tx.execute("INSERT OR REPLACE INTO file_hashes VALUES(?,?,?,?,?,?,?,?,?)", params![vid, r.idx, r.inner, r.h.whole.size as i64, r.h.whole.crc, r.h.whole.md5, r.h.whole.sha1, bare, r.h.ra_md5]);
                    }
                    let _ = tx.execute("INSERT OR IGNORE INTO version_hashed VALUES(?,?)", params![vid, now()]);
                    // With checksums, RetroAchievements can find the game more surely than by title.
                    let _ = tx.execute("DELETE FROM game_ra WHERE how<>'hash' AND game_id=(SELECT game_id FROM versions WHERE id=?)", [vid]);
                    let _ = tx.commit();
                };
            }
            if !system.is_empty() { ensure(&app, system, false).await; }
            if let Err(e) = check(&app.db.get(), vid) { tracing::warn!("checking version {vid}: {e:?}"); let _ = app.db.get().execute("INSERT OR IGNORE INTO version_checks(version_id,state,checked_at) VALUES(?,'none',?)", params![vid, now()]); }
        }
        n
    }
}

/// What the versions table shows for one version.
pub fn check_json(db: &Connection, version: i64) -> Value {
    db.query_row("SELECT state,source,name,matched,total FROM version_checks WHERE version_id=?", [version], |r| Ok(json!({"state": r.get::<_, String>(0)?, "source": r.get::<_, String>(1)?, "name": r.get::<_, String>(2)?, "matched": r.get::<_, i64>(3)?, "total": r.get::<_, i64>(4)?})))
        .optional().ok().flatten().unwrap_or_else(|| json!({"state": "pending"}))
}

// ---- Admin ----

pub async fn status(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let db = app.db.get();
    let sets = db.prepare("SELECT system,source,version,entries,fetched_at FROM dat_sets WHERE entries>0 ORDER BY system,source")?
        .query_map([], |r| Ok(json!({"system": r.get::<_, String>(0)?, "source": r.get::<_, String>(1)?, "version": r.get::<_, String>(2)?, "entries": r.get::<_, i64>(3)?, "fetched_at": r.get::<_, i64>(4)?})))?.collect::<Result<Vec<_>, _>>()?;
    let mut counts = serde_json::Map::new();
    for r in db.prepare("SELECT state,COUNT(*) FROM version_checks GROUP BY state")?.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))? { let (k, n) = r?; counts.insert(k, json!(n)); }
    let pending: i64 = db.query_row("SELECT COUNT(*) FROM versions v LEFT JOIN version_checks c ON c.version_id=v.id WHERE c.version_id IS NULL", [], |r| r.get(0))?;
    counts.insert("pending".into(), json!(pending));
    let unmatched = db.prepare("SELECT g.id,g.title,g.platform,v.id,v.label,c.state FROM version_checks c JOIN versions v ON v.id=c.version_id JOIN games g ON g.id=v.game_id WHERE c.state IN('unmatched','partial') ORDER BY g.sort_title LIMIT 200")?
        .query_map([], |r| Ok(json!({"game_id": r.get::<_, i64>(0)?, "title": r.get::<_, String>(1)?, "platform": r.get::<_, String>(2)?, "version_id": r.get::<_, i64>(3)?, "label": r.get::<_, String>(4)?, "state": r.get::<_, String>(5)?})))?.collect::<Result<Vec<_>, _>>()?;
    Ok(Json(json!({"sets": sets, "counts": counts, "unmatched": unmatched})))
}

/// Fetches the lists for every system in the archive again, then checks everything.
pub async fn refresh(State(app): State<App>, u: User) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    let systems: Vec<String> = app.db.get().prepare("SELECT DISTINCT platform FROM games")?.query_map([], |r| r.get::<_, String>(0))?.flatten().filter_map(|p| platform_info(&p).map(|x| x.0.to_string())).collect();
    app.db.audit(u.who(), "refresh_dats", &format!("{} systems", systems.len()));
    let a = app.clone();
    tokio::spawn(async move { for s in systems { ensure(&a, &s, true).await; } });
    Ok(Json(json!({"ok": true})))
}

/// An admin adds an official No-Intro or Redump list: a .dat file, or a ZIP of them.
pub async fn upload(State(app): State<App>, u: User, body: Bytes) -> Res<Json<Value>> {
    u.need(Role::Admin)?;
    if body.len() > 200 << 20 { return Err(AppError::bad("That file is over 200 MB.")); }
    let texts: Vec<String> = if body.starts_with(b"PK") {
        let mut z = zip::ZipArchive::new(std::io::Cursor::new(body.to_vec())).map_err(|_| AppError::bad("That ZIP file couldn't be opened."))?;
        (0..z.len()).filter_map(|i| { let mut f = z.by_index(i).ok()?; if !f.name().to_lowercase().ends_with(".dat") && !f.name().to_lowercase().ends_with(".xml") { return None; } let mut s = String::new(); f.read_to_string(&mut s).ok()?; Some(s) }).collect()
    } else { vec![String::from_utf8_lossy(&body).into_owned()] };
    let mut added = vec![];
    let mut skipped = vec![];
    for t in texts {
        let Some(d) = tokio::task::spawn_blocking(move || parse_dat(&t)).await.ok().flatten() else { skipped.push("a file that isn't a DAT list".to_string()); continue };
        match system_of_list(&d.name) {
            Some(sys) => { let n = store_dat(&mut app.db.get(), sys, "custom", &d)?; added.push(json!({"system": sys, "entries": n, "platforms": platforms_of(sys)})); }
            None => skipped.push(d.name),
        }
    }
    if added.is_empty() { return Err(AppError::bad(format!("No list matched a system the archive knows. Read: {}.", if skipped.is_empty() { "nothing".to_string() } else { skipped.join(", ") }))); }
    app.db.audit(u.who(), "upload_dats", &format!("{} lists", added.len()));
    Ok(Json(json!({"added": added, "skipped": skipped})))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_both_list_forms() {
        let c = r#"clrmamepro (
	name "Nintendo - Game Boy Advance"
	version "2026.11.14"
)

game (
	name "Pocket Monsters - FireRed (Japan)"
	rom ( name "Pocket Monsters - FireRed (Japan).gba" size 16777216 crc 3B2056E9 md5 47596DB5A16556C60027E7BF372EC917 sha1 04139887B6CD8F53269ACA098295B006DDBA6CFE serial "BPRJ" )
)
game (
	name "Two (Disc) (Track 1)"
	rom ( name "a (Track 01).bin" size 10 crc 0000000A sha1 AA )
	rom ( name "a (Track 02).bin" size 20 crc 0000000B sha1 BB )
)"#;
        let d = parse_dat(c).unwrap();
        assert_eq!((d.name.as_str(), d.version.as_str(), d.roms.len()), ("Nintendo - Game Boy Advance", "2026.11.14", 3));
        assert_eq!(d.roms[0].sha1, "04139887B6CD8F53269ACA098295B006DDBA6CFE");
        assert_eq!((d.roms[2].game.as_str(), d.roms[2].size, d.roms[2].crc.as_str()), ("Two (Disc) (Track 1)", 20, "0000000B"));
        let x = r#"<?xml version="1.0"?><datafile><header><name>Nintendo - Game Boy Advance (Parent-Clone)</name><version>20261201</version></header>
<game name="Mario &amp; Luigi (USA)"><description>x</description><rom name="Mario &amp; Luigi (USA).gba" size="16777216" crc="ab12cd34" md5="x" sha1="deadbeef"/></game></datafile>"#;
        let d = parse_dat(x).unwrap();
        assert_eq!(system_of_list(&d.name), Some("Nintendo - Game Boy Advance"));
        assert_eq!((d.roms[0].game.as_str(), d.roms[0].crc.as_str(), d.roms[0].sha1.as_str()), ("Mario & Luigi (USA)", "AB12CD34", "DEADBEEF"));
    }

    #[test]
    fn strips_headers_and_fixes_byte_order() {
        let mut nes = b"NES\x1a".to_vec(); nes.extend([0u8; 12]); nes.extend(b"GAME");
        let h = hash(&nes[..], "NES", nes.len() as u64).unwrap();
        let plain = hash(&b"GAME"[..], "Game Boy", 4).unwrap();
        assert_eq!(h.bare.as_ref().unwrap().sha1, plain.whole.sha1);
        assert_eq!(h.ra_md5.as_deref(), Some(plain.whole.md5.to_lowercase().as_str()));
        let z64 = [0x80u8, 0x37, 0x12, 0x40, 1, 2, 3, 4];
        let v64 = [0x37u8, 0x80, 0x40, 0x12, 2, 1, 4, 3];
        let n64 = [0x40u8, 0x12, 0x37, 0x80, 4, 3, 2, 1];
        let a = hash(&z64[..], "Nintendo 64", 8).unwrap();
        assert!(a.bare.is_none());
        assert_eq!(hash(&v64[..], "Nintendo 64", 8).unwrap().bare.unwrap().sha1, a.whole.sha1);
        assert_eq!(hash(&n64[..], "Nintendo 64", 8).unwrap().bare.unwrap().sha1, a.whole.sha1);
        assert!(hash(&b"x"[..], "PlayStation", 1).unwrap().ra_md5.is_none());
    }

    #[tokio::test]
    #[ignore = "reaches GitHub"]
    async fn live_libretro_list() {
        let t = reqwest::get("https://raw.githubusercontent.com/libretro/libretro-database/master/metadat/no-intro/Nintendo%20-%20Game%20Boy%20Advance.dat").await.unwrap().text().await.unwrap();
        let d = parse_dat(&t).unwrap();
        println!("{} {} {}", d.name, d.version, d.roms.len());
        assert!(d.roms.len() > 2000);
        assert!(d.roms.iter().any(|r| r.game == "Pocket Monsters - FireRed (Japan)" && r.sha1 == "04139887B6CD8F53269ACA098295B006DDBA6CFE"));
        assert_eq!(system_of_list(&d.name), Some("Nintendo - Game Boy Advance"));
    }
}
