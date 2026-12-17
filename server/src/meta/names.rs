//! Turning file names into titles, and comparing titles.
use regex::Regex;
use std::sync::LazyLock;

macro_rules! re { ($n:ident, $r:expr) => { static $n: LazyLock<Regex> = LazyLock::new(|| Regex::new($r).unwrap()); } }

re!(GROUPS, r"[\(\[\{][^\)\]\}]*[\)\]\}]");
re!(VERSION, r"(?i)(?:^|[\s_\-\.\(\[])(v\.?\s?\d+(?:[\._]\d+)*[a-z]?|build[\s_\.]?\d+|\d+[\._]\d+[\._]\d+(?:[\._]\d+)*[a-z]?|\d+\.\d+[a-z]?)(?:$|[\s_\-\.\)\]])");
re!(NOISE, r"(?i)\b(setup|installer|install|gog|steam|steamrip|repack|portable|drm[\s\-]?free|win(?:dows)?(?:32|64)?|linux|macos|osx|x64|x86|amd64|multi\d*|update|retail|full game|fpkg|ps[45]|(?:CUSA|PPSA|PCS[A-H]|B[CL][EJKU][SDM]|NP[EHJKU][A-Z]|U[CL][EJKU][SM])[\s\-]?\d{5})\b");
re!(SONY, r"\b(CUSA|PPSA|PCS[A-H]|B[CL][EJKU][SDM]|NP[EHJKU][A-Z]|U[CL][EJKU][SM])[ _-]?\d{5}");
re!(CAMEL, r"([a-z])([A-Z0-9])|([A-Z])([A-Z][a-z])");
re!(EDITION, r"(?i)\b(game of the year|goty|definitive|complete|enhanced|ultimate|deluxe|gold|special|remastered|anniversary|collector'?s|director'?s cut|standard|digital)\b( edition)?|\bedition\b");

/// (extension, platform, libretro thumbnail system, IGDB platform id)
pub const ROMS: &[(&str, &str, &str, u32)] = &[
    ("nes", "NES", "Nintendo - Nintendo Entertainment System", 18),
    ("unf", "NES", "Nintendo - Nintendo Entertainment System", 18),
    ("fds", "Famicom Disk System", "Nintendo - Family Computer Disk System", 51),
    ("sfc", "SNES", "Nintendo - Super Nintendo Entertainment System", 19),
    ("smc", "SNES", "Nintendo - Super Nintendo Entertainment System", 19),
    ("n64", "Nintendo 64", "Nintendo - Nintendo 64", 4),
    ("z64", "Nintendo 64", "Nintendo - Nintendo 64", 4),
    ("v64", "Nintendo 64", "Nintendo - Nintendo 64", 4),
    ("rvz", "GameCube", "Nintendo - GameCube", 21),
    ("gcm", "GameCube", "Nintendo - GameCube", 21),
    ("gcz", "GameCube", "Nintendo - GameCube", 21),
    ("wbfs", "Wii", "Nintendo - Wii", 5),
    ("wad", "Wii", "Nintendo - Wii (Digital)", 5),
    ("wua", "Wii U", "Nintendo - Wii U", 41),
    ("wux", "Wii U", "Nintendo - Wii U", 41),
    ("nsp", "Nintendo Switch", "Nintendo - Nintendo Switch", 130),
    ("xci", "Nintendo Switch", "Nintendo - Nintendo Switch", 130),
    ("nsz", "Nintendo Switch", "Nintendo - Nintendo Switch", 130),
    ("xcz", "Nintendo Switch", "Nintendo - Nintendo Switch", 130),
    ("gb", "Game Boy", "Nintendo - Game Boy", 33),
    ("gbc", "Game Boy Color", "Nintendo - Game Boy Color", 22),
    ("gba", "Game Boy Advance", "Nintendo - Game Boy Advance", 24),
    ("nds", "Nintendo DS", "Nintendo - Nintendo DS", 20),
    ("3ds", "Nintendo 3DS", "Nintendo - Nintendo 3DS", 37),
    ("cia", "Nintendo 3DS", "Nintendo - Nintendo 3DS", 37),
    ("vb", "Virtual Boy", "Nintendo - Virtual Boy", 87),
    ("md", "Mega Drive / Genesis", "Sega - Mega Drive - Genesis", 29),
    ("gen", "Mega Drive / Genesis", "Sega - Mega Drive - Genesis", 29),
    ("smd", "Mega Drive / Genesis", "Sega - Mega Drive - Genesis", 29),
    ("32x", "Sega 32X", "Sega - 32X", 30),
    ("sms", "Master System", "Sega - Master System - Mark III", 64),
    ("gg", "Game Gear", "Sega - Game Gear", 35),
    ("gdi", "Dreamcast", "Sega - Dreamcast", 23),
    ("cdi", "Dreamcast", "Sega - Dreamcast", 23),
    ("pbp", "PlayStation", "Sony - PlayStation", 7),
    ("cso", "PlayStation Portable", "Sony - PlayStation Portable", 38),
    ("vpk", "PlayStation Vita", "Sony - PlayStation Vita", 46),
    ("pce", "TurboGrafx-16", "NEC - PC Engine - TurboGrafx 16", 86),
    ("a26", "Atari 2600", "Atari - 2600", 59),
    ("a78", "Atari 7800", "Atari - 7800", 60),
    ("lnx", "Atari Lynx", "Atari - Lynx", 61),
    ("j64", "Atari Jaguar", "Atari - Jaguar", 62),
    ("ngp", "Neo Geo Pocket", "SNK - Neo Geo Pocket", 119),
    ("ngc", "Neo Geo Pocket Color", "SNK - Neo Geo Pocket Color", 120),
    ("ws", "WonderSwan", "Bandai - WonderSwan", 57),
    ("wsc", "WonderSwan Color", "Bandai - WonderSwan Color", 123),
    ("adf", "Amiga", "Commodore - Amiga", 16),
    ("d64", "Commodore 64", "Commodore - 64", 15),
];
/// Platforms whose files share extensions (iso, bin, chd), so they come from hints or the uploader.
pub const DISC: &[(&str, &str, &str, u32)] = &[
    ("psx", "PlayStation", "Sony - PlayStation", 7),
    ("ps1", "PlayStation", "Sony - PlayStation", 7),
    ("ps2", "PlayStation 2", "Sony - PlayStation 2", 8),
    ("ps3", "PlayStation 3", "Sony - PlayStation 3", 9),
    ("psp", "PlayStation Portable", "Sony - PlayStation Portable", 38),
    ("saturn", "Saturn", "Sega - Saturn", 32),
    ("segacd", "Sega CD", "Sega - Mega-CD - Sega CD", 78),
    ("dreamcast", "Dreamcast", "Sega - Dreamcast", 23),
    ("gamecube", "GameCube", "Nintendo - GameCube", 21),
    ("wii", "Wii", "Nintendo - Wii", 5),
    ("xbox", "Xbox", "Microsoft - Xbox", 11),
    ("xbox360", "Xbox 360", "Microsoft - Xbox 360", 12),
    ("dos", "DOS", "DOS", 13),
    ("arcade", "Arcade", "MAME", 52),
    // An empty box art system means libretro keeps none for it.
    ("ps4", "PlayStation 4", "", 48),
    ("ps5", "PlayStation 5", "", 167),
    ("xboxone", "Xbox One", "", 49),
    ("xboxseries", "Xbox Series X|S", "", 169),
    ("switch2", "Nintendo Switch 2", "", 508),
    ("3do", "3DO", "The 3DO Company - 3DO", 50),
    ("neogeo", "Neo Geo", "SNK - Neo Geo", 80),
    ("neogeocd", "Neo Geo CD", "SNK - Neo Geo CD", 136),
    ("sg1000", "SG-1000", "Sega - SG-1000", 84),
    ("atarist", "Atari ST", "Atari - ST", 63),
    ("atari5200", "Atari 5200", "Atari - 5200", 66),
    ("intellivision", "Intellivision", "Mattel - Intellivision", 67),
    ("colecovision", "ColecoVision", "Coleco - ColecoVision", 68),
    ("vectrex", "Vectrex", "GCE - Vectrex", 70),
    ("msx", "MSX", "Microsoft - MSX", 27),
    ("zxspectrum", "ZX Spectrum", "Sinclair - ZX Spectrum", 26),
    ("amstradcpc", "Amstrad CPC", "Amstrad - CPC", 25),
    ("android", "Android", "", 34),
];
/// The order people pick from: by maker, newest last.
const ORDER: &[&str] = &[
    "PC (Windows)", "Linux", "macOS", "DOS", "Android",
    "PlayStation", "PlayStation 2", "PlayStation 3", "PlayStation 4", "PlayStation 5", "PlayStation Portable", "PlayStation Vita",
    "Xbox", "Xbox 360", "Xbox One", "Xbox Series X|S",
    "NES", "Famicom Disk System", "SNES", "Nintendo 64", "GameCube", "Wii", "Wii U", "Nintendo Switch", "Nintendo Switch 2",
    "Game Boy", "Game Boy Color", "Game Boy Advance", "Nintendo DS", "Nintendo 3DS", "Virtual Boy",
    "SG-1000", "Master System", "Mega Drive / Genesis", "Sega CD", "Sega 32X", "Saturn", "Dreamcast", "Game Gear",
    "Atari 2600", "Atari 5200", "Atari 7800", "Atari Lynx", "Atari Jaguar", "Atari ST",
    "Arcade", "Neo Geo", "Neo Geo CD", "Neo Geo Pocket", "Neo Geo Pocket Color", "TurboGrafx-16", "3DO", "WonderSwan", "WonderSwan Color",
    "Intellivision", "ColecoVision", "Vectrex", "Amiga", "Amstrad CPC", "Commodore 64", "MSX", "ZX Spectrum",
];
/// Consoles whose games are mostly sold on Steam too, so its details and art fit them.
pub fn is_modern(p: &str) -> bool { matches!(p, "PlayStation 3" | "PlayStation 4" | "PlayStation 5" | "Xbox 360" | "Xbox One" | "Xbox Series X|S" | "Nintendo Switch" | "Nintendo Switch 2" | "PlayStation Vita") }

/// Sony prints a product code on everything, and its letters name the console.
pub fn sony_code(name: &str) -> Option<&'static str> {
    let n = name.to_uppercase();
    let c = SONY.captures(&n)?;
    Some(match &c[1][..2] { "CU" => "PlayStation 4", "PP" => "PlayStation 5", "PC" => "PlayStation Vita", "UL" | "UC" => "PlayStation Portable", "SL" | "SC" => return None, _ => "PlayStation 3" })
}

/// A package file's first bytes tell a PlayStation package from a Mac installer.
pub fn pkg_platform(head: &[u8]) -> Option<&'static str> {
    match head.get(..4)? {
        b"\x7fCNT" => Some("PlayStation 4"),
        b"\x7fFIH" => Some("PlayStation 5"),
        b"\x7fPKG" => Some(if head.get(6..8) == Some(&[0, 1]) { "PlayStation 3" } else { "PlayStation Vita" }),
        b"xar!" => Some("macOS"),
        _ => None,
    }
}

/// The console of an upload when its largest file has an extension only one console uses.
pub fn platform_by_ext<'a>(files: impl Iterator<Item = (&'a str, u64)>) -> Option<&'static str> {
    let (mut total, mut best) = (0, ("", 0));
    for (p, s) in files { total += s; if s > best.1 { best = (p, s); } }
    let e = ext(best.0);
    ROMS.iter().find(|r| r.0 == e).filter(|_| best.1 * 2 > total).map(|r| r.1)
}

pub fn platforms() -> Vec<&'static str> {
    ORDER.iter().copied().chain(["Other"]).collect()
}

pub fn platform_info(name: &str) -> Option<(&'static str, u32)> {
    ROMS.iter().chain(DISC).find(|p| p.1 == name).map(|p| (p.2, p.3))
}

pub fn ext(p: &str) -> String { p.rsplit('/').next().unwrap_or("").rsplit_once('.').map(|x| x.1.to_lowercase()).unwrap_or_default() }

pub fn is_pc(platform: &str) -> bool { matches!(platform, "" | "PC (Windows)" | "Linux" | "macOS" | "DOS") }

fn strip_ext(s: &str) -> &str {
    match s.rsplit_once('.') {
        Some((a, e)) if !a.is_empty() && (1..=5).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric()) && e.chars().any(|c| c.is_ascii_alphabetic()) => {
            a.strip_suffix(".tar").unwrap_or(a)
        }
        _ => s,
    }
}

pub fn version_in(name: &str) -> String {
    VERSION.captures(strip_ext(name)).map(|c| c[1].replace('_', ".")).unwrap_or_default()
}

pub fn clean_title(name: &str, is_file: bool) -> String {
    let base = if is_file { strip_ext(name) } else { name };
    let mut s = GROUPS.replace_all(base, " ").into_owned();
    if let Some(m) = VERSION.captures(&s).and_then(|c| c.get(1)) {
        if m.start() > 2 { s.truncate(m.start()); }
    }
    if !s.trim().contains(' ') { s = s.replace(['.', '+'], " "); }
    s = s.replace('_', " ");
    if !s.trim().contains(' ') && !s.trim().contains('-') { s = CAMEL.replace_all(&s, "$1$3 $2$4").into_owned(); }
    let stripped = NOISE.replace_all(&s, " ").into_owned();
    if stripped.chars().any(|c| c.is_alphanumeric()) { s = stripped; }
    let mut s = s.split_whitespace().collect::<Vec<_>>().join(" ");
    s = s.trim_matches(|c: char| "-_.,~ ".contains(c)).to_string();
    // "Legend of Zelda, The - A Link to the Past"
    for art in ["The", "A", "An"] {
        let pat = format!(", {art}");
        if let Some(i) = s.find(&pat) {
            let after = &s[i + pat.len()..];
            if after.is_empty() || after.starts_with(" -") || after.starts_with(':') { s = format!("{art} {}{after}", &s[..i]); break; }
        }
    }
    if !s.is_empty() && !s.chars().any(|c| c.is_uppercase()) {
        s = s.split(' ').map(|w| { let mut c = w.chars(); c.next().map(|f| f.to_uppercase().chain(c).collect::<String>()).unwrap_or_default() }).collect::<Vec<_>>().join(" ");
    }
    if s.is_empty() { name.to_string() } else { s }
}

pub fn sort_title(t: &str) -> String {
    let l = t.to_lowercase();
    for a in ["the ", "a ", "an "] { if let Some(r) = l.strip_prefix(a) { return r.to_string(); } }
    l
}

fn tokens(t: &str) -> Vec<String> {
    const ROMAN: &[&str] = &["ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv", "xv", "xvi"];
    let t = t.to_lowercase().replace('&', " and ").replace(['\'', '\u{2019}', '™', '®', '©'], "");
    let t: String = t.chars().map(|c| match c { 'é' | 'è' | 'ê' | 'ë' => 'e', 'á' | 'à' | 'ä' | 'â' | 'ā' => 'a', 'ö' | 'ó' | 'ô' | 'ō' => 'o', 'ü' | 'ú' | 'û' | 'ū' => 'u', 'í' | 'ï' | 'î' => 'i', 'ñ' => 'n', 'ç' => 'c', c if c.is_alphanumeric() => c, _ => ' ' }).collect();
    t.split_whitespace().enumerate().filter(|(_, w)| *w != "the")
        .map(|(i, w)| if i == 0 { w.to_string() } else { ROMAN.iter().position(|r| r == &w).map_or(w.to_string(), |p| (p + 2).to_string()) }).collect()
}

/// 0 to 1. Sequel numbers must agree, and a shorter name may match a longer one with a subtitle.
pub fn similarity(a: &str, b: &str) -> f64 {
    let (ta, tb) = (tokens(a), tokens(b));
    if ta.is_empty() || tb.is_empty() { return 0.0; }
    if ta.concat() == tb.concat() { return 1.0; }
    let (ea, eb) = (tokens(&EDITION.replace_all(a, " ")), tokens(&EDITION.replace_all(b, " ")));
    if !ea.is_empty() && ea.concat() == eb.concat() { return 0.96; }
    let lev = strsim::normalized_levenshtein(&ea.concat(), &eb.concat());
    let (s, l) = if ea.len() < eb.len() { (&ea, &eb) } else { (&eb, &ea) };
    let mut score = lev;
    let nums = |t: &[String]| t.iter().filter(|w| w.chars().all(|c| c.is_ascii_digit())).cloned().collect::<Vec<_>>();
    // A name that stops before the subtitle. On its own that is only a hint ("Super Mario" begins many
    // titles), but with a sequel number ("Witcher 3") it settles the matter.
    if !s.is_empty() && l.starts_with(s) && s.concat().len() >= 4 {
        score = score.max(0.76 + 0.1 * s.len() as f64 / l.len() as f64 + if nums(s).is_empty() { 0.0 } else { 0.1 });
    }
    if nums(&ea) != nums(&eb) { score *= 0.7; }
    score.min(0.95)
}

re!(TAG, r"(?s)<!--.*?-->|<(/?)([a-zA-Z0-9]+)([^>]*)>");

/// Store pages describe games in HTML. Keep the structure as light Markdown, so nothing can run
/// in a client and people can edit the text.
pub fn html_to_text(html: &str) -> String {
    let mut out = String::new();
    let mut at = 0;
    let mut skip: Option<String> = None;
    let push = |out: &mut String, t: &str| {
        let t = unescape(t).replace(['\r', '\n', '\t', '\u{a0}'], " ");
        let mut t = t.as_str();
        if out.is_empty() || out.ends_with(['\n', ' ']) { t = t.trim_start(); }
        let mut sp = false;
        for c in t.chars() { if c == ' ' { if !sp { out.push(' '); } sp = true; } else { sp = false; out.push(c); } }
    };
    for m in TAG.captures_iter(html) {
        let all = m.get(0).unwrap();
        if skip.is_none() { push(&mut out, &html[at..all.start()]); }
        at = all.end();
        let Some(name) = m.get(2) else { continue };
        let (close, name) = (&m[1] == "/", name.as_str().to_lowercase());
        if let Some(s) = &skip { if close && *s == name { skip = None; } continue; }
        match (name.as_str(), close) {
            ("script" | "style", false) => skip = Some(name),
            ("br", _) => out.push('\n'),
            ("p" | "div" | "ul" | "ol" | "table", _) => out.push_str("\n\n"),
            ("h1" | "h2" | "h3" | "h4", false) => out.push_str("\n\n## "),
            ("h1" | "h2" | "h3" | "h4", true) => out.push_str("\n\n"),
            ("li", false) => out.push_str("\n- "),
            _ => {}
        }
    }
    if skip.is_none() { push(&mut out, &html[at..]); }
    let mut lines: Vec<String> = vec![];
    for l in out.lines() {
        let l = l.trim();
        if l == "##" || l == "-" { continue; }
        if l.is_empty() && lines.last().is_none_or(|x| x.is_empty()) { continue; }
        // Keep a list together when the page put space between its entries.
        if l.starts_with("- ") && lines.len() > 1 && lines[lines.len() - 1].is_empty() && lines[lines.len() - 2].starts_with("- ") { lines.pop(); }
        lines.push(l.to_string());
    }
    lines.join("\n").trim().to_string()
}

pub fn unescape(s: &str) -> String {
    static ENT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"&(#x?[0-9a-fA-F]+|[a-zA-Z]+);").unwrap());
    ENT.replace_all(s, |c: &regex::Captures| {
        let e = &c[1];
        if let Some(n) = e.strip_prefix('#') {
            let v = n.strip_prefix(['x', 'X']).map_or_else(|| n.parse().ok(), |h| u32::from_str_radix(h, 16).ok());
            return v.and_then(char::from_u32).map(String::from).unwrap_or_default();
        }
        match e { "amp" => "&", "lt" => "<", "gt" => ">", "quot" => "\"", "apos" => "'", "nbsp" => " ", "reg" => "®", "trade" => "™", "copy" => "©",
            "ndash" => "–", "mdash" => "—", "hellip" => "…", "rsquo" => "’", "lsquo" => "‘", "rdquo" => "”", "ldquo" => "“", "bull" => "•", "eacute" => "é", _ => &c[0] }.to_string()
    }).into_owned()
}

/// "18 Apr, 2011", "Apr 18, 2011", "2011-04-18T..", "2011.04.18" or "2011" to ISO form.
pub fn iso_date(s: &str) -> String {
    let w: Vec<&str> = s.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    const M: [&str; 12] = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
    let month = w.iter().find_map(|x| M.iter().position(|m| x.to_lowercase().starts_with(m)));
    let year = w.iter().find(|x| x.len() == 4 && x.parse::<u32>().is_ok_and(|y| (1950..2100).contains(&y)));
    let Some(y) = year else { return String::new() };
    if let Some(m) = month {
        return match w.iter().find_map(|x| x.parse::<u32>().ok().filter(|d| (1..=31).contains(d))) {
            Some(d) => format!("{y}-{:02}-{d:02}", m + 1),
            None => format!("{y}-{:02}", m + 1),
        };
    }
    if w.len() >= 3 && w[0] == *y {
        if let (Ok(m), Ok(d)) = (w[1].parse::<u32>(), w[2].trim_end_matches(|c: char| !c.is_ascii_digit()).split(|c: char| !c.is_ascii_digit()).next().unwrap_or("").parse::<u32>()) {
            if (1..=12).contains(&m) && (1..=31).contains(&d) { return format!("{y}-{m:02}-{d:02}"); }
        }
    }
    y.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn titles() {
        for (n, file, want) in [
            ("setup_stardew_valley_1.5.6.1988831614_(53038).exe", true, "Stardew Valley"),
            ("Super Mario World (USA).sfc", true, "Super Mario World"),
            ("Legend of Zelda, The - A Link to the Past (USA).sfc", true, "The Legend of Zelda - A Link to the Past"),
            ("Portal 2", false, "Portal 2"),
            ("Half-Life 2", false, "Half-Life 2"),
            ("Cyberpunk 2077", false, "Cyberpunk 2077"),
            ("DarkSouls3", false, "Dark Souls 3"),
            ("Hollow.Knight.v1.5.78.11833", false, "Hollow Knight"),
            ("Hades [GOG] v1.38", false, "Hades"),
            ("DOOM", false, "DOOM"),
            ("Baldur's Gate 3", false, "Baldur's Gate 3"),
            ("celeste-linux.zip", true, "Celeste"),
            ("S.T.A.L.K.E.R. Shadow of Chernobyl", false, "S.T.A.L.K.E.R. Shadow of Chernobyl"),
        ] { assert_eq!(clean_title(n, file), want, "{n}"); }
        assert_eq!(clean_title("Amber_Road_CUSA12345_v1.02_[PS4].pkg", true), "Amber Road");
        assert_eq!(clean_title("PPSA01234 - Amber Road", false), "Amber Road");
        assert_eq!(version_in("setup_stardew_valley_1.5.6.1988831614_(53038).exe"), "1.5.6.1988831614");
        assert_eq!(version_in("Portal 2"), "");
    }
    #[test]
    fn platform_list() {
        for p in ROMS.iter().chain(DISC) { assert!(ORDER.contains(&p.1), "{} is missing from ORDER", p.1); }
        for p in ["PlayStation 4", "PlayStation 5"] { assert!(platforms().contains(&p) && platform_info(p).is_some()); }
        assert_eq!(sony_code("Amber Road [CUSA12345]"), Some("PlayStation 4"));
        assert_eq!(sony_code("ppsa01234-app"), Some("PlayStation 5"));
        assert_eq!(sony_code("Portal 2"), None);
        assert_eq!(pkg_platform(b"\x7fCNT\0\0\0\0"), Some("PlayStation 4"));
        assert_eq!(pkg_platform(b"xar!\0\x1c\0\x01"), Some("macOS"));
        assert_eq!(platform_by_ext([("a/x.nsz", 90), ("b.txt", 5)].into_iter()), Some("Nintendo Switch"));
        assert_eq!(platform_by_ext([("readme.md", 5), ("game.dll", 500)].into_iter()), None);
    }
    #[test]
    fn compare() {
        assert_eq!(similarity("Dark Souls III", "DARK SOULS™ III"), 1.0);
        assert_eq!(similarity("Final Fantasy 7", "FINAL FANTASY VII"), 1.0);
        assert!(similarity("Portal", "Portal 2") < 0.8);
        assert!(similarity("Witcher 3", "The Witcher 3: Wild Hunt") > 0.88);
        assert!(similarity("Super Mario World", "Super Mario") < 0.88);
        assert!(similarity("Portal", "Portal Stories: Mel") < 0.88);
        assert!(similarity("Skyrim", "The Elder Scrolls V: Skyrim") < 0.88);
        assert!(similarity("Bioshock", "BioShock Remastered") > 0.9);
        assert!(similarity("Hades", "Hades II") < 0.8);
        assert!(similarity("Celeste", "Terraria") < 0.5);
    }
    #[test]
    fn html() {
        assert_eq!(html_to_text("<h2>About</h2><p>Fast &amp; fun.<br>Yes</p><ul><li>One</li><li>Two</li></ul><script>alert(1)</script><img src=x onerror=y>"), "## About\n\nFast & fun.\nYes\n\n- One\n- Two");
        assert_eq!(html_to_text("<strong>Minimum:</strong><br><ul><li>OS: 10<br></li><li>RAM: 8 GB<br></li></ul>"), "Minimum:\n\n- OS: 10\n- RAM: 8 GB");
    }
    #[test]
    fn dates() {
        for (a, b) in [("18 Apr, 2011", "2011-04-18"), ("Apr 18, 2011", "2011-04-18"), ("2011-04-18T00:00:00+02:00", "2011-04-18"), ("2017.02.24", "2017-02-24"), ("2011", "2011"), ("Coming soon", "")] { assert_eq!(iso_date(a), b, "{a}"); }
    }
}
