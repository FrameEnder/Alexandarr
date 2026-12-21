use super::*;
use axum::{body::Body, extract::ConnectInfo, http::Request};
use http_body_util::BodyExt;
use tower_service::Service;

struct T { app: App, r: Router, _rx: tokio::sync::mpsc::UnboundedReceiver<i64>, dir: PathBuf }
impl Drop for T { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }

fn start() -> T {
    let _ = rustls::crypto::ring::default_provider().install_default();
    let dir = std::env::temp_dir().join(format!("alx-{}", auth::random_token(10)));
    let cfg = Config { data: dir.join("data"), library: dir.join("library"), port: 0, tls: false, secure_cookie: false };
    let (app, rx) = open(cfg, String::new()).unwrap();
    T { r: router(app.clone()), app, _rx: rx, dir }
}

impl T {
    async fn raw(&mut self, m: &str, p: &str, key: &str, body: Vec<u8>, ct: &str) -> (u16, axum::http::HeaderMap, Vec<u8>) {
        let mut q = Request::builder().method(m).uri(format!("/api/v1{p}")).header("content-type", ct);
        if !key.is_empty() { q = q.header("authorization", format!("Bearer {key}")); }
        let mut q = q.body(Body::from(body)).unwrap();
        q.extensions_mut().insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 1))));
        let r = self.r.call(q).await.unwrap();
        let (s, h) = (r.status().as_u16(), r.headers().clone());
        (s, h, r.into_body().collect().await.unwrap().to_bytes().to_vec())
    }
    async fn j(&mut self, m: &str, p: &str, key: &str, b: Value) -> (u16, Value) {
        let body = if b.is_null() { vec![] } else { b.to_string().into_bytes() };
        let (s, _, b) = self.raw(m, p, key, body, "application/json").await;
        (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
    }
    fn user(&self, name: &str, role: &str) -> String {
        let id = auth::create_user(&self.app, name, "x", role, false).unwrap();
        auth::issue_key(&self.app, id, "key", "t", None).unwrap().1
    }
    async fn upload(&mut self, key: &str, name: &str, files: &[(&str, Vec<u8>)]) -> i64 {
        let list: Vec<Value> = files.iter().map(|f| json!({"path": f.0, "size": f.1.len()})).collect();
        let (s, u) = self.j("POST", "/uploads", key, json!({"name": name, "kind": "folder", "files": list, "dirs": ["empty/dir"]})).await;
        assert_eq!(s, 201, "{u}");
        let id = u["id"].as_str().unwrap().to_string();
        let mut body = vec![];
        for (i, f) in files.iter().enumerate() { for (c, part) in f.1.chunks(files::CHUNK as usize).enumerate() { body.extend(files::frame_header(i as u32, c as u32, part.len() as u32, &files::sha256(part))); body.extend(part); } }
        let (s, _, b) = self.raw("POST", &format!("/uploads/{id}/chunks"), key, body, "application/octet-stream").await;
        assert_eq!(s, 200, "{}", String::from_utf8_lossy(&b));
        let (s, d) = self.j("POST", &format!("/uploads/{id}/complete"), key, Value::Null).await;
        assert_eq!(s, 200, "{d}");
        d["game_id"].as_i64().unwrap()
    }
}

#[tokio::test]
async fn every_route_is_documented_and_served() {
    let mut t = start();
    let k = t.user("root", "admin");
    for e in apidoc::API {
        let p = e.path.replace("{hash}", &"0".repeat(64)).replace("{kind}", "nope").replace("{name}", "nope").replace("{id}", "999").replace("{rev}", "1").replace("{index}", "0").replace("{game}", "999").replace("{*path}", "nope/x.m3u8");
        let (s, _, b) = t.raw(e.method, &p, if e.path == "/auth/logout" { "bad" } else { &k }, b"{}".to_vec(), "application/json").await;
        let b = String::from_utf8_lossy(&b);
        assert!(s != 405 && !b.contains("That address"), "{} {} -> {s} {b}", e.method, e.path);
        // Without a key, everything but the public routes is closed.
        if e.who != "anyone" { assert_eq!(t.raw(e.method, &p, "", b"{}".to_vec(), "application/json").await.0, 401, "{} {}", e.method, e.path); }
    }
    let src = include_str!("main.rs");
    let routes = regex::Regex::new(r#"\.route\("([^"]+)""#).unwrap();
    for c in routes.captures_iter(src) { if !c[1].contains('\\') { assert!(apidoc::API.iter().any(|e| e.path == &c[1]), "{} is not documented", &c[1]); } }
    for e in apidoc::API { for b in [e.body, e.reply] { if !b.is_empty() && !b.starts_with('(') { serde_json::from_str::<Value>(b).unwrap_or_else(|x| panic!("{}: {x}", e.path)); } } }
}

#[tokio::test]
async fn roles_are_enforced() {
    let mut t = start();
    let (a, m, u) = (t.user("root", "admin"), t.user("mia", "mod"), t.user("sam", "user"));
    let g = t.upload(&u, "Example Quest", &[("game.exe", vec![1; 100])]).await;
    for e in apidoc::API.iter().filter(|e| e.who == "admin" || e.who == "mod") {
        let p = e.path.replace("{name}", "steam").replace("{id}", "1").replace("{game}", "1");
        let body: Value = serde_json::from_str(e.body).unwrap_or(json!({}));
        assert_eq!(t.j(e.method, &p, &u, body.clone()).await.0, 403, "user on {} {}", e.method, e.path);
        if e.who == "admin" { assert_eq!(t.j(e.method, &p, &m, body).await.0, 403, "mod on {} {}", e.method, e.path); }
    }
    // Mod flags, admin hides, users lose sight of it.
    let (s, f) = t.j("POST", &format!("/games/{g}/flags"), &m, json!({"reason": "broken", "note": "stops at 40%"})).await;
    assert_eq!(s, 200);
    assert_eq!(t.j("POST", &format!("/games/{g}/flags"), &m, json!({"reason": "broken"})).await.0, 409);
    assert_eq!(t.j("POST", &format!("/flags/{}/resolve", f["id"]), &a, json!({"action": "hide", "suspend_uploader": true})).await.0, 200);
    assert_eq!(t.j("GET", &format!("/games/{g}"), &m, Value::Null).await.0, 404);
    assert_eq!(t.j("GET", "/versions/1/manifest", &m, Value::Null).await.0, 404);
    assert_eq!(t.j("GET", &format!("/games/{g}"), &a, Value::Null).await.0, 200);
    assert_eq!(t.j("GET", "/me", &u, Value::Null).await.0, 403, "suspended account still works");
    // The only admin can't lock everyone out.
    assert_eq!(t.j("PATCH", "/admin/users/1", &a, json!({"role": "user"})).await.0, 409);
    assert_eq!(t.j("PATCH", "/admin/users/1", &a, json!({"disabled": true})).await.0, 409);
}

#[tokio::test]
async fn transfers_are_exact() {
    let mut t = start();
    let k = t.user("sam", "user");
    let big: Vec<u8> = (0..files::CHUNK as usize + 12345).map(|i| (i * 31 % 251) as u8).collect();
    let files = [("bin/game.exe", big.clone()), ("empty.txt", vec![]), ("data/Ünï.pak", vec![7; 10])];
    t.upload(&k, "Example_Quest_v1.2.3", &files).await;
    let (_, g) = t.j("GET", "/games/1", &k, Value::Null).await;
    assert_eq!(g["title"], "Example Quest");
    assert_eq!(g["versions"][0]["label"], "v1.2.3");
    let (_, m) = t.j("GET", "/versions/1/manifest?start=1", &k, Value::Null).await;
    assert_eq!(m["files"].as_array().unwrap().len(), 3);
    assert_eq!(m["dirs"], json!(["empty/dir"]));
    let (s, h, b) = t.raw("POST", "/versions/1/chunks", &k, br#"{"chunks":[[0,1],[2,0],[0,0]]}"#.to_vec(), "application/json").await;
    assert_eq!(s, 200);
    assert_eq!(h["content-length"], b.len().to_string());
    let tail = &big[files::CHUNK as usize..];
    assert_eq!(&b[12..44], files::sha256(tail));
    assert_eq!(&b[44..44 + tail.len()], tail);
    // Range
    let mut q = Request::get("/api/v1/versions/1/files/0").header("authorization", format!("Bearer {k}")).header("range", "bytes=8388600-8388615").body(Body::empty()).unwrap();
    q.extensions_mut().insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 1))));
    let r = t.r.call(q).await.unwrap();
    assert_eq!(r.status(), 206);
    assert_eq!(r.into_body().collect().await.unwrap().to_bytes(), &big[8388600..8388616]);
    // ZIP opens, is the promised length and holds the same bytes.
    let (_, h, z) = t.raw("GET", "/versions/1/archive.zip", &k, vec![], "").await;
    assert_eq!(h["content-length"], z.len().to_string());
    let mut z = zip::ZipArchive::new(std::io::Cursor::new(z)).unwrap();
    for (p, d) in &files { let mut o = vec![]; std::io::Read::read_to_end(&mut z.by_name(&format!("Example_Quest_v1.2.3/{p}")).unwrap(), &mut o).unwrap(); assert_eq!(&o, d, "{p}"); }
    let (_, c) = t.j("POST", "/uploads/check", &k, json!({"files": [{"name": "nope.bin", "size": 10}, {"name": "ünï.PAK", "size": 10}, {"name": "game.exe", "size": 1}, {"name": "game.exe", "size": big.len()}]})).await;
    assert_eq!(c, json!({"known": [1, 3]}));
    // One person, one day, one download.
    assert_eq!(t.j("GET", "/games/1", &k, Value::Null).await.1["downloads"], 1);
}

#[tokio::test]
async fn bad_uploads_are_refused() {
    let mut t = start();
    let (k, other) = (t.user("sam", "user"), t.user("eve", "user"));
    for p in ["../x", "/etc/x", "a/../../x", "C:\\x"] { assert_eq!(t.j("POST", "/uploads", &k, json!({"name": "x", "kind": "folder", "files": [{"path": p, "size": 1}]})).await.0, 400, "{p}"); }
    assert_eq!(t.j("POST", "/uploads", &k, json!({"name": "../x", "kind": "folder", "files": [{"path": "a", "size": 1}]})).await.0, 400);
    assert_eq!(t.j("POST", "/uploads", &k, json!({"name": "x", "kind": "folder", "files": [{"path": "a", "size": 1}, {"path": "a/b", "size": 1}]})).await.0, 400);
    assert_eq!(t.j("POST", "/uploads", &k, json!({"name": "x", "kind": "folder", "files": [{"path": "a", "size": 1u64 << 43}]})).await.0, 507);
    let (_, u) = t.j("POST", "/uploads", &k, json!({"name": "x", "kind": "folder", "files": [{"path": "a", "size": 3}, {"path": "b", "size": 3}]})).await;
    let id = u["id"].as_str().unwrap().to_string();
    assert_eq!(t.j("GET", &format!("/uploads/{id}"), &other, Value::Null).await.0, 404);
    // A damaged chunk is reported, a good one beside it is kept, and finishing is refused.
    let mut body = files::frame_header(0, 0, 3, &files::sha256(b"abc")).to_vec();
    body.extend(b"abX");
    body.extend(files::frame_header(1, 0, 3, &files::sha256(b"def")));
    body.extend(b"def");
    let (_, _, r) = t.raw("POST", &format!("/uploads/{id}/chunks"), &k, body, "").await;
    assert_eq!(serde_json::from_slice::<Value>(&r).unwrap(), json!({"stored": 1, "bad": [[0, 0]]}));
    assert_eq!(t.j("GET", &format!("/uploads/{id}"), &k, Value::Null).await.1["have"], json!([[1, 0, 1]]));
    assert_eq!(t.j("POST", &format!("/uploads/{id}/complete"), &k, Value::Null).await.1["error"]["code"], "incomplete");
    // After a restart, a chunk that never reached the disk is asked for again.
    t.app.checked_uploads.lock().clear();
    std::fs::write(t.dir.join("library/.incoming").join(&id).join("b"), b"zzz").unwrap();
    let (_, r) = t.j("GET", &format!("/uploads/{id}"), &k, Value::Null).await;
    assert_eq!((r["have"].clone(), r["received"].clone()), (json!([]), json!(0)));
    assert_eq!(t.j("DELETE", &format!("/uploads/{id}"), &k, Value::Null).await.0, 200);
    assert!(!t.dir.join("library/.incoming").join(&id).exists());
}

#[tokio::test]
async fn editing_searching_and_undo() {
    let mut t = start();
    let (k, o) = (t.user("sam", "user"), t.user("eve", "user"));
    let a = t.upload(&k, "Silver Harbor", &[("a", vec![1])]).await;
    let b = t.upload(&k, "Silver Harbor 2", &[("a", vec![2])]).await;
    let (s, g) = t.j("PATCH", &format!("/games/{a}"), &o, json!({"tags": ["Sailing", "Co-op"], "genres": ["Adventure"], "short_description": "Trade, sail, repeat."})).await;
    assert_eq!(s, 200, "{g}");
    assert_eq!(g["locked"], json!(["genres", "short_description", "tags"]));
    t.j("PATCH", &format!("/games/{b}"), &o, json!({"tags": ["Sailing"]})).await;
    let ids = |v: &Value| v["games"].as_array().unwrap().iter().map(|g| g["id"].as_i64().unwrap()).collect::<Vec<_>>();
    assert_eq!(ids(&t.j("GET", "/games?q=silv&sort=title", &k, Value::Null).await.1), [a, b]);
    assert_eq!(ids(&t.j("GET", "/games?tags=sailing,Co-op", &k, Value::Null).await.1), [a]);
    assert_eq!(ids(&t.j("GET", "/games?q=harbr", &k, Value::Null).await.1).len(), 2, "spelling slip");
    assert!(ids(&t.j("GET", "/games?q=zzzzqq", &k, Value::Null).await.1).is_empty());
    assert_eq!(t.j("GET", "/games?q=%22%27%3B--*(", &k, Value::Null).await.0, 200);
    assert_eq!(ids(&json!({"games": t.j("GET", &format!("/games/{a}/related"), &k, Value::Null).await.1})), [b]);
    assert_eq!(t.j("GET", "/home", &k, Value::Null).await.1["total"], 2);
    assert_eq!(t.j("GET", "/games/suggest?q=sail", &k, Value::Null).await.1["tags"][0]["count"], 2);
    let (_, h) = t.j("GET", &format!("/games/{a}/history"), &k, Value::Null).await;
    let (_, g) = t.j("POST", &format!("/games/{a}/history/{}/restore", h[0]["id"]), &k, Value::Null).await;
    assert_eq!((g["tags"].clone(), g["locked"].clone()), (json!([]), json!([])));
    assert_eq!(t.j("PATCH", &format!("/games/{a}"), &k, json!({"website": "javascript:alert(1)"})).await.0, 400);
    assert_eq!(t.j("PATCH", &format!("/games/{a}"), &k, json!({"uploader_id": 1})).await.0, 400);
    t.app.settings.write().edit_policy = "uploader".into();
    assert_eq!(t.j("PATCH", &format!("/games/{a}"), &o, json!({"title": "x"})).await.0, 403);
    assert_eq!(t.j("PATCH", &format!("/games/{a}"), &k, json!({"title": "The Silver Harbor"})).await.1["sort_title"], "silver harbor");
    // Artwork
    let mut png = vec![];
    image::DynamicImage::new_rgb8(700, 1050).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    let (s, _, r) = t.raw("PUT", &format!("/games/{a}/art/cover"), &k, png, "image/png").await;
    assert_eq!(s, 200);
    let url = serde_json::from_slice::<Value>(&r).unwrap()["art"]["cover"].as_str().unwrap().trim_start_matches("/api/v1").to_string();
    let (s, h, small) = t.raw("GET", &format!("{url}?w=300"), &k, vec![], "").await;
    assert_eq!((s, h["content-type"].to_str().unwrap()), (200, "image/jpeg"));
    assert_eq!(image::load_from_memory(&small).unwrap().width(), 320);
    let mut png = vec![];
    image::DynamicImage::new_rgb8(64, 36).write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png).unwrap();
    let (_, _, r) = t.raw("PUT", &format!("/games/{a}/art/screenshots"), &k, png, "").await;
    let shots = serde_json::from_slice::<Value>(&r).unwrap()["screenshots"].clone();
    assert_eq!(shots.as_array().unwrap().len(), 1);
    assert_eq!(t.j("PATCH", &format!("/games/{a}"), &k, json!({"screenshots": shots})).await.1["screenshots"], shots);
    assert_eq!(t.raw("PUT", &format!("/games/{a}/art/cover"), &k, b"<svg onload=alert(1)>".to_vec(), "").await.0, 400);
    assert_eq!(t.raw("GET", "/art-preview?url=http://127.0.0.1:22/", &k, vec![], "").await.0, 400);
}

#[tokio::test]
async fn setup_and_sign_in() {
    let mut t = start();
    let code = t.app.setup_code.clone();
    assert_eq!(t.j("POST", "/setup", "", json!({"code": "WRONG", "username": "bob", "password": "longenough"})).await.0, 403);
    assert_eq!(t.j("POST", "/setup", "", json!({"code": code, "username": "bob", "password": "short"})).await.0, 400);
    assert_eq!(t.j("POST", "/setup", "", json!({"code": code, "username": "bob", "password": "longenough"})).await.0, 200);
    assert_eq!(t.j("POST", "/setup", "", json!({"code": code, "username": "eve", "password": "longenough"})).await.0, 409);
    let (s, r) = t.j("POST", "/auth/login", "", json!({"username": "BOB", "password": "longenough", "want": "key", "device": "PC"})).await;
    assert_eq!((s, r["user"]["role"].as_str()), (200, Some("admin")));
    let key = r["api_key"].as_str().unwrap().to_string();
    assert_eq!(t.j("GET", "/me", &key, Value::Null).await.0, 200);
    // A cookie alone can read but not change anything.
    let (_, h, _) = t.raw("POST", "/auth/login", "", json!({"username": "bob", "password": "longenough"}).to_string().into_bytes(), "application/json").await;
    let c = h["set-cookie"].to_str().unwrap().split(';').next().unwrap().to_string();
    for (extra, want) in [(false, 403), (true, 200)] {
        let mut q = Request::post("/api/v1/me/keys").header("cookie", &c).header("content-type", "application/json");
        if extra { q = q.header("x-alexandarr", "1"); }
        let mut q = q.body(Body::from(r#"{"name":"x"}"#)).unwrap();
        q.extensions_mut().insert(ConnectInfo(SocketAddr::from(([127, 0, 0, 1], 1))));
        assert_eq!(t.r.call(q).await.unwrap().status().as_u16(), want);
    }
    for _ in 0..8 { assert_eq!(t.j("POST", "/auth/login", "", json!({"username": "bob", "password": "nope"})).await.0, 401); }
    assert_eq!(t.j("POST", "/auth/login", "", json!({"username": "bob", "password": "longenough"})).await.0, 429);
}

#[tokio::test]
async fn library_shelves_trailers_and_recommendations() {
    let mut t = start();
    let (a, m, sam, kim) = (t.user("root", "admin"), t.user("mia", "mod"), t.user("sam", "user"), t.user("kim", "user"));
    let mut ids = vec![];
    for (name, tags, dev) in [("Crypt Crawler", ["Roguelike", "Dungeon Crawler", "Pixel Graphics"], "Moon Forge"), ("Deep Delve", ["Roguelike", "Dungeon Crawler", "Turn-Based"], "Moon Forge"),
        ("Rune Runner", ["Roguelike", "Action", "Pixel Graphics"], "Other Studio"), ("Turbo Lap", ["Racing", "Arcade", "Driving"], "Speed Co"), ("Drift King", ["Racing", "Driving", "Simulation"], "Speed Co"),
        ("Hollow Halls", ["Roguelike", "Metroidvania", "Pixel Graphics"], "Third Team")] {
        let g = t.upload(&a, name, &[("game.exe", name.as_bytes().repeat(10))]).await;
        let (s, v) = t.j("PATCH", &format!("/games/{g}"), &a, json!({"tags": tags, "genres": ["Indie"], "developer": dev})).await;
        assert_eq!(s, 200, "{v}");
        ids.push(g);
    }
    let [crypt, delve, rune, turbo, drift, hollow] = ids[..] else { unreachable!() };

    // Nothing to go on yet: still something to show.
    let (_, r) = t.j("GET", "/recommendations", &sam, Value::Null).await;
    assert_eq!(r["games"].as_array().unwrap().len(), 6);

    // Marks, and favorite and not interested replacing each other.
    let (s, mine) = t.j("PUT", &format!("/games/{crypt}/marks/favorite"), &sam, Value::Null).await;
    assert_eq!(s, 200);
    assert_eq!(mine["favorite"], true);
    assert_eq!(t.j("PUT", &format!("/games/{crypt}/marks/wishlist"), &sam, Value::Null).await.0, 400);
    t.j("PUT", &format!("/games/{turbo}/marks/favorite"), &sam, Value::Null).await;
    let (_, mine) = t.j("PUT", &format!("/games/{turbo}/marks/ignored"), &sam, Value::Null).await;
    assert_eq!((mine["favorite"].clone(), mine["ignored"].clone()), (json!(false), json!(true)));

    let (_, r) = t.j("GET", "/recommendations", &sam, Value::Null).await;
    let got: Vec<i64> = r["games"].as_array().unwrap().iter().map(|g| g["id"].as_i64().unwrap()).collect();
    assert!(!got.contains(&crypt) && !got.contains(&turbo), "{got:?}");
    // Roguelikes first, the racing game last.
    assert!(got.iter().position(|x| *x == delve) < got.iter().position(|x| *x == drift), "{got:?}");
    assert!(got.iter().position(|x| *x == rune) < got.iter().position(|x| *x == drift), "{got:?}");
    assert!(r["games"][0]["reason"]["text"].as_str().unwrap().contains("Crypt Crawler"), "{}", r["games"][0]["reason"]);
    // Rare traits count for more than ones most games share.
    assert_eq!(r["taste"][0], "Dungeon Crawler");

    // Someone else who liked Crypt Crawler also liked Hollow Halls, so it rises.
    t.j("PUT", &format!("/games/{crypt}/marks/played"), &kim, Value::Null).await;
    t.j("PUT", &format!("/games/{hollow}/marks/favorite"), &kim, Value::Null).await;
    let (_, r) = t.j("GET", "/recommendations?limit=3", &sam, Value::Null).await;
    assert_eq!(r["games"].as_array().unwrap().len(), 3);
    assert!(r["games"].as_array().unwrap().iter().any(|g| g["id"] == hollow), "{r}");

    let (_, rel) = t.j("GET", &format!("/games/{delve}/related"), &sam, Value::Null).await;
    assert_eq!(rel[0]["id"], crypt, "{rel}");

    // Collections are private to their owner.
    let (s, c) = t.j("POST", "/collections", &sam, json!({"name": "Dungeon nights", "game_id": delve})).await;
    assert_eq!(s, 201, "{c}");
    let cid = c["id"].as_i64().unwrap();
    assert_eq!(t.j("POST", "/collections", &sam, json!({"name": "dungeon NIGHTS"})).await.0, 409);
    assert_eq!(t.j("PUT", &format!("/collections/{cid}/games/{rune}"), &sam, Value::Null).await.0, 200);
    assert_eq!(t.j("GET", &format!("/collections/{cid}"), &kim, Value::Null).await.0, 404);
    let (_, c) = t.j("GET", &format!("/collections/{cid}"), &sam, Value::Null).await;
    assert_eq!(c["games"].as_array().unwrap().len(), 2);
    let (_, g) = t.j("GET", &format!("/games/{rune}"), &sam, Value::Null).await;
    assert_eq!(g["mine"]["collections"], json!([cid]));
    assert_eq!(t.j("PATCH", &format!("/collections/{cid}"), &sam, json!({"name": "Crawlers"})).await.1["name"], "Crawlers");
    let (_, l) = t.j("GET", "/library", &sam, Value::Null).await;
    assert_eq!(l["counts"], json!({"favorite": 1, "played": 0, "ignored": 1, "downloaded": 0}));
    assert_eq!(l["collections"][0]["count"], 2);
    let (_, f) = t.j("GET", "/library/favorite", &sam, Value::Null).await;
    assert_eq!(f["games"][0]["id"], crypt);
    assert_eq!(t.j("GET", "/library/wishlist", &sam, Value::Null).await.0, 404);
    let (_, side) = t.j("GET", "/library/games", &sam, Value::Null).await;
    let names: Vec<&str> = side["games"].as_array().unwrap().iter().map(|g| g["title"].as_str().unwrap()).collect();
    assert_eq!(names, vec!["Crypt Crawler", "Deep Delve", "Rune Runner", "Turbo Lap"], "{side}");
    assert_eq!(side["games"][0]["favorite"], true);
    assert_eq!(side["games"][1]["collections"], json!([cid]));
    assert_eq!(side["collections"][0]["name"], "Crawlers");
    let (_, all) = t.j("GET", "/library/games?all=true", &sam, Value::Null).await;
    assert_eq!(all["games"].as_array().unwrap().len(), 6);
    assert_eq!(t.j("DELETE", &format!("/collections/{cid}"), &sam, Value::Null).await.0, 200);

    // Shelves: moderators curate, everyone sees them on the front page.
    assert_eq!(t.j("POST", "/shelves", &sam, json!({"title": "Nope"})).await.0, 403);
    let (s, sh) = t.j("POST", "/shelves", &m, json!({"title": "Staff picks", "games": [hollow, delve]})).await;
    assert_eq!(s, 201, "{sh}");
    let picks = sh["id"].as_i64().unwrap();
    assert_eq!(sh["games"][0]["id"], hollow);
    let (s, sh) = t.j("POST", "/shelves", &m, json!({"title": "Need for speed", "rule": {"tags": "Racing", "sort": "title"}})).await;
    assert_eq!(s, 201, "{sh}");
    let speed = sh["id"].as_i64().unwrap();
    assert_eq!(sh["games"].as_array().unwrap().iter().map(|g| g["id"].as_i64().unwrap()).collect::<Vec<_>>(), vec![drift, turbo]);
    assert_eq!(t.j("PUT", &format!("/shelves/{speed}/games/{crypt}"), &m, Value::Null).await.0, 400);
    assert_eq!(t.j("PATCH", &format!("/shelves/{speed}"), &m, json!({"rule": {"status": "any"}})).await.0, 400);
    t.j("PUT", &format!("/shelves/{picks}/games/{rune}"), &m, Value::Null).await;
    t.j("POST", "/shelves/order", &m, json!({"ids": [speed, picks]})).await;
    let (_, h) = t.j("GET", "/home", &sam, Value::Null).await;
    assert_eq!(h["shelves"][0]["title"], "Need for speed");
    assert_eq!(h["shelves"][1]["games"].as_array().unwrap().len(), 3);
    assert!(h["for_you"]["games"].as_array().unwrap().iter().all(|g| g["reason"]["text"].is_string()));

    // Trailers can be set by hand, and bad ones are refused.
    let (s, g) = t.j("PATCH", &format!("/games/{crypt}"), &a, json!({"trailers": [
        {"source": "youtube", "src": "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3", "title": "Launch"},
        {"source": "steam", "src": "https://video.akamai.steamstatic.com/store_trailers/1/2/abc/3/hls_264_master.m3u8?t=9", "title": "Gameplay"}]})).await;
    assert_eq!(s, 200, "{g}");
    assert_eq!(g["trailers"][0]["play"], "https://www.youtube.com/watch?v=dQw4w9WgXcQ");
    assert_eq!(g["trailers"][1]["play"], "/api/v1/trailers/steam/1/2/abc/3/hls_264_master.m3u8");
    assert!(g["locked"].as_array().unwrap().contains(&json!("trailers")));
    assert_eq!(t.j("PATCH", &format!("/games/{crypt}"), &a, json!({"trailers": [{"source": "steam", "src": "https://evil.example/x.m3u8"}]})).await.0, 400);
    assert_eq!(t.j("PATCH", &format!("/games/{crypt}"), &a, json!({"trailers": [{"source": "youtube", "src": "not a video"}]})).await.0, 400);
    assert_eq!(t.raw("GET", "/trailers/steam/..%2Fetc/passwd", &sam, vec![], "").await.0, 404);
    // Undo brings the trailers back too.
    let (_, hist) = t.j("GET", &format!("/games/{crypt}/history"), &a, Value::Null).await;
    let (_, g) = t.j("POST", &format!("/games/{crypt}/history/{}/restore", hist[0]["id"]), &a, Value::Null).await;
    assert_eq!(g["trailers"], json!([]));

    // Discovery queue skips what was just looked at.
    t.j("GET", &format!("/games/{delve}"), &sam, Value::Null).await;
    let (_, q) = t.j("GET", "/recommendations?queue=true", &sam, Value::Null).await;
    assert!(q["games"].as_array().unwrap().iter().all(|g| g["id"] != delve), "{q}");
}

#[tokio::test]
async fn verified_dumps_and_retroachievements() {
    let mut t = start();
    let (a, u) = (t.user("root", "admin"), t.user("sam", "user"));
    let good = b"a clean cartridge dump".repeat(40);
    let hacked = b"a translated cartridge".repeat(40);
    let g1 = t.upload(&a, "Clean Game (USA)", &[("Clean Game (USA).gba", good.clone())]).await;
    let g2 = t.upload(&a, "Hacked Game", &[("Hacked Game.gba", hacked)]).await;
    let pc = t.upload(&a, "Some PC Game", &[("game.exe", b"MZ".repeat(50))]).await;
    for g in [g1, g2] { assert_eq!(t.j("PATCH", &format!("/games/{g}"), &a, json!({"platform": "Game Boy Advance"})).await.0, 200); }
    let sha = { use sha1::Digest; crate::auth::hex(&sha1::Sha1::digest(&good)).to_uppercase() };

    // Without a list, the files are read but can't be judged yet.
    while crate::verify::step(&t.app).await > 0 {}
    let (_, v) = t.j("GET", &format!("/games/{g1}"), &u, Value::Null).await;
    assert_eq!(v["versions"][0]["check"]["state"], "unknown", "{}", v["versions"][0]);
    let (_, v) = t.j("GET", &format!("/games/{pc}"), &u, Value::Null).await;
    assert_eq!(v["versions"][0]["check"]["state"], "none");

    // An admin adds an official list.
    let dat = format!(r#"<?xml version="1.0"?><datafile><header><name>Nintendo - Game Boy Advance</name><version>20261201</version></header>
<game name="Clean Game (USA)"><rom name="Clean Game (USA).gba" size="{}" crc="00000000" sha1="{sha}"/></game></datafile>"#, good.len());
    assert_eq!(t.raw("POST", "/admin/dumps/lists", &u, dat.clone().into_bytes(), "application/octet-stream").await.0, 403);
    let (s, _, b) = t.raw("POST", "/admin/dumps/lists", &a, dat.into_bytes(), "application/octet-stream").await;
    assert_eq!(s, 200, "{}", String::from_utf8_lossy(&b));
    assert_eq!(t.raw("POST", "/admin/dumps/lists", &a, b"not a list".to_vec(), "application/octet-stream").await.0, 400);
    while crate::verify::step(&t.app).await > 0 {}
    let (_, v) = t.j("GET", &format!("/games/{g1}"), &u, Value::Null).await;
    assert_eq!(v["versions"][0]["check"], json!({"state": "verified", "source": "custom", "name": "Clean Game (USA)", "matched": 1, "total": 1}));
    let (_, v) = t.j("GET", &format!("/games/{g2}"), &u, Value::Null).await;
    assert_eq!(v["versions"][0]["check"]["state"], "unmatched");
    let (_, st) = t.j("GET", "/admin/dumps", &a, Value::Null).await;
    assert_eq!((st["counts"]["verified"].clone(), st["counts"]["unmatched"].clone()), (json!(1), json!(1)), "{st}");
    assert_eq!(st["unmatched"][0]["title"], "Hacked Game");

    // RetroAchievements: off until an admin adds a key; usernames are saved as given until then.
    let (_, ach) = t.j("GET", &format!("/games/{g1}/achievements"), &u, Value::Null).await;
    assert_eq!(ach["enabled"], false);
    assert_eq!(t.j("PUT", "/me/retroachievements", &u, json!({"username": "bad name!"})).await.0, 400);
    assert_eq!(t.j("PUT", "/me/retroachievements", &u, json!({"username": "Bob_RA"})).await.1["username"], "Bob_RA");
    assert_eq!(t.j("GET", "/me", &u, Value::Null).await.1["ra_user"], "Bob_RA");
    // A system list, as RetroAchievements would send it, links the game by checksum.
    let md5 = { use md5::Digest; crate::auth::hex(&md5::Md5::digest(&good)) };
    {
        let db = t.app.db.get();
        db.execute("INSERT INTO ra_games VALUES(900,5,'Clean Game',12,100,'/Images/1.png'),(901,5,'Hacked Game',3,10,'/Images/2.png')", []).unwrap();
        db.execute("INSERT INTO ra_hashes VALUES(?,900)", [md5.to_lowercase()]).unwrap();
        assert_eq!(crate::ra::find(&db, g1).unwrap(), Some((900, "hash")));
        assert_eq!(crate::ra::find(&db, g2).unwrap(), Some((901, "title")));
        assert_eq!(crate::ra::find(&db, pc).unwrap(), None);
        db.execute("INSERT INTO game_ra VALUES(?,900,'hash',0)", [g1]).unwrap();
    }
    let (_, v) = t.j("GET", &format!("/games/{g1}"), &u, Value::Null).await;
    assert_eq!(v["ra"], json!({"id": 900, "achievements": 12, "points": 100, "how": "hash"}));
    assert_eq!(t.j("PUT", "/me/retroachievements", &u, json!({"username": ""})).await.1["username"], Value::Null);
    assert_eq!(t.raw("GET", "/ra/media/../etc/passwd", &u, vec![], "").await.0, 404);
}

#[tokio::test]
async fn new_versions_reuse_old_chunks() {
    let mut t = start();
    let a = t.user("root", "admin");
    let c = files::CHUNK as usize;
    let old: Vec<u8> = (0..c * 2 + 1000).map(|i| (i % 251) as u8).collect();
    let g = t.upload(&a, "Big Game", &[("big.bin", old.clone())]).await;
    // The new version changes only the tail.
    let mut new = old[..c * 2].to_vec();
    new.extend(b"a patched ending".repeat(100));
    let (s, u) = t.j("POST", "/uploads", &a, json!({"name": "Big Game v2", "kind": "file", "game_id": g, "files": [{"path": "big.bin", "size": new.len()}]})).await;
    assert_eq!(s, 201, "{u}");
    let id = u["id"].as_str().unwrap().to_string();
    let hashes: Vec<String> = new.chunks(c).map(|p| crate::auth::hex(&files::sha256(p))).collect();
    let (s, r) = t.j("POST", &format!("/uploads/{id}/reuse"), &a, json!({"files": [hashes]})).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r, json!({"chunks": 2, "bytes": c * 2}));
    let (_, st) = t.j("GET", &format!("/uploads/{id}"), &a, Value::Null).await;
    assert_eq!(st["have"], json!([[0, 0, 2]]));
    let tail = &new[c * 2..];
    let mut body = files::frame_header(0, 2, tail.len() as u32, &files::sha256(tail)).to_vec();
    body.extend(tail);
    assert_eq!(t.raw("POST", &format!("/uploads/{id}/chunks"), &a, body, "application/octet-stream").await.0, 200);
    let (s, d) = t.j("POST", &format!("/uploads/{id}/complete"), &a, Value::Null).await;
    assert_eq!(s, 200, "{d}");
    let v = d["version_id"].as_i64().unwrap();
    let (s, _, got) = t.raw("GET", &format!("/versions/{v}/files/0"), &a, vec![], "").await;
    assert_eq!(s, 200);
    assert!(got == new, "the rebuilt file differs");
    let (_, game) = t.j("GET", &format!("/games/{g}"), &a, Value::Null).await;
    assert_eq!(game["versions"][0]["reused"], json!(c * 2));
    let (_, stats) = t.j("GET", "/admin/stats", &a, Value::Null).await;
    assert_eq!(stats["reused"], json!(c * 2));
}

#[tokio::test]
async fn cloud_saves_keep_revisions_and_catch_conflicts() {
    use base64::Engine;
    let b64 = |d: &[u8]| base64::engine::general_purpose::STANDARD.encode(d);
    let mut t = start();
    let (a, sam) = (t.user("root", "admin"), t.user("sam", "user"));
    let g = t.upload(&a, "Pocket Comet", &[("Pocket Comet (Europe).gba", vec![7; 64])]).await;
    let (_, p) = t.j("POST", "/saves/plan", &sam, json!({"games": [g]})).await;
    assert_eq!(p["games"][g.to_string()]["names"], json!(["Pocket Comet (Europe)"]));
    assert!(p["games"][g.to_string()]["set"].is_null());
    let (s, set) = t.j("POST", "/saves", &sam, json!({"kind": "game", "game_id": g})).await;
    assert_eq!(s, 200, "{set}");
    let id = set["id"].as_i64().unwrap();
    assert_eq!((set["title"].as_str(), set["game_id"].as_i64()), (Some("Pocket Comet"), Some(g)));
    assert_eq!(t.j("POST", "/saves", &sam, json!({"kind": "game", "game_id": g})).await.1["id"], json!(id));
    let push = |base: Value, data: &[u8], mode: &str| json!({"base": base, "digest": crate::auth::hex(&files::sha256(data)), "device": "Thor", "mode": mode, "files": [{"path": "saves/Pocket Comet (Europe).srm", "data": b64(data)}]});
    let (s, r1) = t.j("POST", &format!("/saves/{id}/revisions"), &sam, push(Value::Null, b"first", "")).await;
    assert_eq!(s, 200, "{r1}");
    let r1 = r1["rev"].as_i64().unwrap();
    // A second device that never synced can't silently replace it.
    let (s, e) = t.j("POST", &format!("/saves/{id}/revisions"), &sam, push(Value::Null, b"other", "")).await;
    assert_eq!((s, e["error"]["code"].as_str()), (409, Some("save_conflict")));
    // It can keep its copy aside, then take the cloud one.
    let (s, aside) = t.j("POST", &format!("/saves/{id}/revisions"), &sam, push(Value::Null, b"other", "aside")).await;
    assert_eq!(s, 200);
    assert_eq!(aside["set"]["head"], json!(r1));
    let (s, r2) = t.j("POST", &format!("/saves/{id}/revisions"), &sam, push(json!(r1), b"second", "")).await;
    assert_eq!(s, 200);
    let r2 = r2["rev"].as_i64().unwrap();
    let (_, f) = t.j("GET", &format!("/saves/revisions/{r2}/files"), &sam, Value::Null).await;
    assert_eq!(f["files"], json!([{"path": "saves/Pocket Comet (Europe).srm", "data": b64(b"second")}]));
    let (s, h, z) = t.raw("GET", &format!("/saves/revisions/{r2}/zip"), &sam, vec![], "").await;
    assert_eq!((s, h["content-type"].to_str().unwrap()), (200, "application/zip"));
    assert_eq!(crate::saves::read_zip(&{ let p = t.dir.join("z.zip"); std::fs::write(&p, z).unwrap(); p }).unwrap(), vec![("saves/Pocket Comet (Europe).srm".to_string(), b"second".to_vec())]);
    // Bringing back the first one makes a new head with its files.
    let (s, back) = t.j("POST", &format!("/saves/revisions/{r1}/restore"), &sam, Value::Null).await;
    assert_eq!(s, 200, "{back}");
    let r3 = back["rev"].as_i64().unwrap();
    assert_eq!(back["set"]["digest"], json!(crate::auth::hex(&files::sha256(b"first"))));
    let (_, f) = t.j("GET", &format!("/saves/revisions/{r3}/files"), &sam, Value::Null).await;
    assert_eq!(f["files"][0]["data"], json!(b64(b"first")));
    // Old revisions are pruned; the head stays.
    let mut base = r3;
    for i in 0..14 { base = t.j("POST", &format!("/saves/{id}/revisions"), &sam, push(json!(base), format!("save {i}").as_bytes(), "")).await.1["rev"].as_i64().unwrap(); }
    let (_, full) = t.j("GET", &format!("/saves/{id}"), &sam, Value::Null).await;
    let list = full["list"].as_array().unwrap();
    assert_eq!(list.len() as i64, crate::saves::KEEP + 1);
    assert_eq!(list[0]["id"], json!(base));
    assert_eq!(list[0]["head"], json!(true));
    assert_eq!(std::fs::read_dir(t.dir.join("data/saves").join(id.to_string())).unwrap().count() as i64, crate::saves::KEEP + 1);
    // Paths can't climb out, and other people can't see the set.
    let bad = json!({"base": base, "digest": "x", "files": [{"path": "../../etc/x", "data": ""}]});
    assert_eq!(t.j("POST", &format!("/saves/{id}/revisions"), &sam, bad).await.0, 400);
    assert_eq!(t.j("GET", &format!("/saves/{id}"), &a, Value::Null).await.0, 404);
    assert_eq!(t.j("GET", &format!("/saves/revisions/{base}/files"), &a, Value::Null).await.0, 404);
    // Named folder sets are matched by name.
    let (_, f1) = t.j("POST", "/saves", &sam, json!({"kind": "folder", "name": "PCSX2 memory cards"})).await;
    let (_, f2) = t.j("POST", "/saves", &sam, json!({"kind": "folder", "name": "pcsx2 MEMORY cards"})).await;
    assert_eq!(f1["id"], f2["id"]);
    let (_, p) = t.j("POST", "/saves/plan", &sam, json!({"games": [g]})).await;
    assert_eq!(p["sets"].as_array().unwrap().len(), 1);
    assert_eq!(p["games"][g.to_string()]["set"]["head"], json!(base));
    assert_eq!(t.j("DELETE", &format!("/saves/{id}"), &sam, Value::Null).await.0, 200);
    assert!(!t.dir.join("data/saves").join(id.to_string()).exists());
}

#[tokio::test]
async fn fingerprints_let_devices_find_games() {
    let mut t = start();
    let a = t.user("root", "admin");
    let c = files::CHUNK as usize;
    let rom: Vec<u8> = (0..c + 500).map(|i| (i * 7 % 253) as u8).collect();
    let g = t.upload(&a, "Pocket Comet", &[("Pocket Comet (Europe).gba", rom.clone()), ("empty.txt", vec![])]).await;
    let (s, f) = t.j("GET", "/library/fingerprints", &a, Value::Null).await;
    assert_eq!(s, 200, "{f}");
    let files = f["files"].as_array().unwrap();
    assert_eq!(files.len(), 1, "empty files are left out");
    let parts: Vec<[u8; 32]> = rom.chunks(c).map(files::sha256).collect();
    assert_eq!(files[0]["s"], json!(rom.len()));
    assert_eq!(files[0]["f"], json!(crate::auth::hex(&parts[0])));
    assert_eq!(files[0]["w"], json!(crate::auth::hex(&files::sha256(&parts.concat()))));
    let v = files[0]["v"].as_i64().unwrap();
    assert_eq!(f["versions"][v.to_string()]["game_id"], json!(g));
    assert_eq!(f["chunk"], json!(c));
}

#[tokio::test]
async fn finishing_twice_or_uploading_the_same_files_never_makes_a_copy() {
    let mut t = start();
    let a = t.user("root", "admin");
    let rom = vec![9u8; 5000];
    let (s, u) = t.j("POST", "/uploads", &a, json!({"name": "Ultra Moon.3ds", "kind": "file", "files": [{"path": "Ultra Moon.3ds", "size": rom.len()}]})).await;
    assert_eq!(s, 201);
    let id = u["id"].as_str().unwrap().to_string();
    let mut body = files::frame_header(0, 0, rom.len() as u32, &files::sha256(&rom)).to_vec();
    body.extend(&rom);
    assert_eq!(t.raw("POST", &format!("/uploads/{id}/chunks"), &a, body, "application/octet-stream").await.0, 200);
    let (_, first) = t.j("POST", &format!("/uploads/{id}/complete"), &a, Value::Null).await;
    // The app missed that answer and asks again: same game, nothing new.
    let (s, again) = t.j("POST", &format!("/uploads/{id}/complete"), &a, Value::Null).await;
    assert_eq!(s, 200, "{again}");
    assert_eq!((again["game_id"].clone(), again["version_id"].clone()), (first["game_id"].clone(), first["version_id"].clone()));
    let (s, st) = t.j("GET", &format!("/uploads/{id}"), &a, Value::Null).await;
    assert_eq!((s, st["state"].as_str()), (200, Some("done")));
    assert_eq!(st["version_id"], first["version_id"]);
    assert_eq!(t.j("GET", "/admin/stats", &a, Value::Null).await.1["uploads_in_progress"], json!(0));
    // The same file uploaded again from scratch, under another name: pointed at what's there.
    let (_, u2) = t.j("POST", "/uploads", &a, json!({"name": "copy.3ds", "kind": "file", "files": [{"path": "copy.3ds", "size": rom.len()}]})).await;
    let id2 = u2["id"].as_str().unwrap().to_string();
    let mut body = files::frame_header(0, 0, rom.len() as u32, &files::sha256(&rom)).to_vec();
    body.extend(&rom);
    t.raw("POST", &format!("/uploads/{id2}/chunks"), &a, body, "application/octet-stream").await;
    let (s, dup) = t.j("POST", &format!("/uploads/{id2}/complete"), &a, Value::Null).await;
    assert_eq!(s, 200, "{dup}");
    assert_eq!(dup["already_there"], json!(true));
    assert_eq!(dup["version_id"], first["version_id"]);
    assert_eq!(t.j("GET", "/games", &a, Value::Null).await.1["total"], json!(1));
}

#[tokio::test]
async fn duplicates_already_made_are_found_and_cleaned() {
    let mut t = start();
    let (a, sam) = (t.user("root", "admin"), t.user("sam", "user"));
    let keep = t.upload(&a, "Pokemon Moon", &[("Pokemon Moon.3ds", vec![3; 7000])]).await;
    // A copy made the old way: another game with a version holding the same files.
    let copy = {
        let db = t.app.db.get();
        db.execute("INSERT INTO games(title,sort_title,platform,created_at,updated_at) VALUES('Pokemon Moon','pokemon moon','Nintendo 3DS',9e9,9e9)", []).unwrap();
        let g = db.last_insert_rowid();
        let (v0, root): (i64, String) = db.query_row("SELECT id,root FROM versions WHERE game_id=?", [keep], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        std::fs::create_dir_all(t.dir.join("library").join(format!("{root}-copy"))).unwrap();
        db.execute("INSERT INTO versions(game_id,label,kind,name,root,size,file_count,chunk_size,dirs,created_at) SELECT ?1,label,kind,name,?2,size,file_count,chunk_size,dirs,9e9 FROM versions WHERE id=?3", rusqlite::params![g, format!("{root}-copy"), v0]).unwrap();
        let v = db.last_insert_rowid();
        db.execute("INSERT INTO version_files SELECT ?1,idx,path,size,exec,hashes FROM version_files WHERE version_id=?2", rusqlite::params![v, v0]).unwrap();
        g
    };
    assert_eq!(t.raw("PUT", &format!("/games/{copy}/marks/favorite"), &sam, vec![], "").await.0, 200);
    let (s, d) = t.j("GET", "/admin/duplicates", &a, Value::Null).await;
    assert_eq!(s, 200, "{d}");
    let g = &d["groups"][0]["copies"];
    assert_eq!((g[0]["game_id"].as_i64(), g[1]["game_id"].as_i64()), (Some(keep), Some(copy)), "oldest first");
    assert_eq!(t.j("GET", "/admin/duplicates", &sam, Value::Null).await.0, 403);
    let (s, r) = t.j("POST", "/admin/duplicates/clean", &a, json!({})).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r, json!({"versions": 1, "games": 1}));
    assert_eq!(t.j("GET", &format!("/games/{copy}"), &a, Value::Null).await.0, 404);
    assert_eq!(t.j("GET", &format!("/games/{keep}"), &sam, Value::Null).await.1["mine"]["favorite"], json!(true), "the favorite moved to the game that stayed");
    assert!(t.j("GET", "/admin/duplicates", &a, Value::Null).await.1["groups"].as_array().unwrap().is_empty());
}

#[tokio::test]
async fn same_names_with_different_contents_are_shown_and_kept_by_choice() {
    let mut t = start();
    let a = t.user("root", "admin");
    let c = files::CHUNK as usize;
    let mut rom = vec![5u8; c * 2 + 10];
    let first = t.upload(&a, "A Link Between Worlds", &[("ALBW (USA).cci", rom.clone())]).await;
    rom[c + 3] = 6; // one piece differs
    let second = t.upload(&a, "A Link Between Worlds", &[("ALBW (USA).cci", rom)]).await;
    assert_ne!(first, second);
    let (_, d) = t.j("GET", "/admin/duplicates", &a, Value::Null).await;
    assert!(d["groups"].as_array().unwrap().is_empty(), "not identical");
    let g = &d["similar"][0];
    assert_eq!(g["copies"][1]["differs"], json!(1));
    assert_eq!(g["copies"][1]["pieces"], json!(3));
    // Removing every exact copy leaves these alone.
    assert_eq!(t.j("POST", "/admin/duplicates/clean", &a, json!({})).await.1, json!({"versions": 0, "games": 0}));
    // Keep the newer one, by choice.
    let keep = g["copies"][1]["version_id"].as_i64().unwrap();
    let (s, r) = t.j("POST", "/admin/duplicates/clean", &a, json!({"key": g["key"], "keep": keep})).await;
    assert_eq!(s, 200, "{r}");
    assert_eq!(r, json!({"versions": 1, "games": 1}));
    assert_eq!(t.j("GET", &format!("/games/{first}"), &a, Value::Null).await.0, 404);
    assert_eq!(t.j("GET", &format!("/games/{second}"), &a, Value::Null).await.0, 200);
}
