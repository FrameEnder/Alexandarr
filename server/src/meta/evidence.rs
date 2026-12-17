//! What the uploaded files themselves say about which game they are.
use super::names::{self, ROMS};
use md5::{Digest, Md5};
use serde::{Deserialize, Serialize};
use sha1::Sha1;
use std::{io::Read, path::Path};

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Evidence {
    pub ready: bool,
    pub platform_set: bool,
    pub platform: String,
    pub titles: Vec<String>,
    pub steam_appid: Option<u64>,
    pub gog_id: Option<u64>,
    pub rom_name: String,
    pub md5: String,
    pub sha1: String,
}

const ROM_HASH_LIMIT: u64 = 2 << 30;

fn hash(mut r: impl Read) -> std::io::Result<(String, String)> {
    let (mut m, mut s) = (Md5::new(), Sha1::new());
    let mut b = vec![0u8; 1 << 20];
    loop {
        let n = r.read(&mut b)?;
        if n == 0 { break; }
        m.update(&b[..n]);
        s.update(&b[..n]);
    }
    Ok((crate::auth::hex(&m.finalize()), crate::auth::hex(&s.finalize())))
}

fn stem(p: &str) -> &str { let f = p.rsplit('/').next().unwrap_or(p); f.rsplit_once('.').map_or(f, |x| x.0) }

pub fn gather(root: &Path, name: &str, kind: &str, files: &[(String, u64)], platform_set: bool, platform: &str) -> Evidence {
    let mut e = Evidence { ready: true, platform_set, platform: platform.to_string(), ..Default::default() };
    let small = |p: &str| std::fs::read_to_string(root.join(p)).ok();
    for (p, size) in files {
        let f = p.rsplit('/').next().unwrap_or(p).to_lowercase();
        if *size > 256 * 1024 { continue; }
        if f == "steam_appid.txt" && e.steam_appid.is_none() {
            e.steam_appid = small(p).and_then(|s| s.trim().trim_matches('\0').parse().ok()).filter(|i| *i != 480);
        } else if f.starts_with("appmanifest_") && f.ends_with(".acf") {
            e.steam_appid = f["appmanifest_".len()..f.len() - 4].parse().ok().or(e.steam_appid);
        } else if f.starts_with("goggame-") && f.ends_with(".info") {
            if let Some(v) = small(p).and_then(|s| serde_json::from_str::<serde_json::Value>(s.trim_start_matches('\u{feff}')).ok()) {
                let id = |k: &str| v[k].as_str().and_then(|s| s.parse().ok());
                // Add-ons name their base game in rootGameId.
                e.gog_id = id("rootGameId").or_else(|| id("gameId")).or(e.gog_id);
                if v["rootGameId"] == v["gameId"] || v["rootGameId"].is_null() { if let Some(n) = v["name"].as_str() { e.titles.push(n.to_string()); } }
            }
        } else if f == "gameinfo" && kind == "folder" {
            // GOG's Linux builds put the title on the first line of this file.
            if let Some(t) = small(p).and_then(|s| s.lines().next().map(|l| l.trim().to_string())).filter(|t| (2..80).contains(&t.len())) { e.titles.push(t); }
        }
    }
    e.titles.push(names::clean_title(name, kind == "file"));

    let rom = |p: &str| ROMS.iter().find(|r| r.0 == names::ext(p));
    let mut found: Option<(&'static str, String)> = None;
    let candidates: Vec<&(String, u64)> = files.iter().filter(|f| rom(&f.0).is_some()).collect();
    // Extensions like .md and .gen also occur inside PC games, so a ROM must be most of the upload.
    let total: u64 = files.iter().map(|f| f.1).sum();
    if let Some(f) = candidates.iter().max_by_key(|f| f.1).filter(|f| f.1 * 2 > total) {
        found = Some((rom(&f.0).unwrap().1, stem(&f.0).to_string()));
        if f.1 < ROM_HASH_LIMIT { if let Ok((m, s)) = std::fs::File::open(root.join(&f.0)).and_then(hash) { (e.md5, e.sha1) = (m, s); } }
    } else if files.len() == 1 && names::ext(&files[0].0) == "zip" {
        if let Some(mut z) = std::fs::File::open(root.join(&files[0].0)).ok().and_then(|f| zip::ZipArchive::new(f).ok()) {
            let roms: Vec<String> = z.file_names().filter(|n| rom(n).is_some() && names::ext(n) != "md").map(String::from).collect();
            if roms.len() == 1 && z.len() <= 4 {
                found = Some((rom(&roms[0]).unwrap().1, stem(&roms[0]).to_string()));
                if let Ok(f) = z.by_name(&roms[0]) {
                    if f.size() < ROM_HASH_LIMIT { if let Ok((m, s)) = hash(f.take(ROM_HASH_LIMIT)) { (e.md5, e.sha1) = (m, s); } }
                }
            }
        }
    }
    if let Some((p, stem)) = found {
        if !platform_set { e.platform = p.to_string(); }
        e.titles.insert(0, names::clean_title(&stem, false));
        e.rom_name = stem;
    } else if !platform_set {
        let l = name.to_lowercase();
        let hint = names::DISC.iter().find(|d| l.split(|c: char| !c.is_alphanumeric()).any(|w| w == d.0));
        let has = |x: &str| files.iter().any(|f| names::ext(&f.0) == x);
        let disc = files.iter().any(|f| matches!(names::ext(&f.0).as_str(), "iso" | "chd" | "cue" | "bin" | "img"));
        // Packages: read the first bytes of the largest one.
        let pkg = files.iter().filter(|f| names::ext(&f.0) == "pkg").max_by_key(|f| f.1).and_then(|f| {
            let mut b = [0u8; 8];
            std::fs::File::open(root.join(&f.0)).ok()?.read_exact(&mut b).ok()?;
            names::pkg_platform(&b)
        });
        let sony = names::sony_code(name).or_else(|| files.iter().find_map(|f| names::sony_code(&f.0)));
        e.platform = match hint {
            _ if sony.is_some() => sony.unwrap().into(),
            _ if pkg.is_some() => pkg.unwrap().into(),
            Some(d) if matches!(d.0, "ps4" | "ps5") && !has("exe") => d.1.into(),
            Some(d) if disc || d.0 == "dos" => d.1.into(),
            // No PC game comes as a CHD, so don't call it one.
            _ if has("chd") || has("gdi") => "Other".into(),
            _ if has("exe") || has("msi") => "PC (Windows)".into(),
            _ if files.iter().any(|f| f.0.contains(".app/Contents/")) || has("dmg") => "macOS".into(),
            _ if has("appimage") || has("x86_64") || has("sh") || has("deb") => "Linux".into(),
            _ => "PC (Windows)".into(),
        };
        if hint.is_some() { e.rom_name = stem(name).to_string(); }
    } else if !names::is_pc(platform) {
        e.rom_name = if kind == "file" { stem(name).to_string() } else { name.to_string() };
    }
    let mut seen = std::collections::HashSet::new();
    e.titles.retain(|t| seen.insert(t.to_lowercase()));
    e
}
