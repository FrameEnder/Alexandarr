//! The API reference. `GET /api/v1/openapi.json` is built from this table, and a test checks that
//! every entry here is served and every served route is listed here.
use serde_json::{json, Map, Value};

pub struct Ep { pub method: &'static str, pub path: &'static str, pub who: &'static str, pub group: &'static str, pub summary: &'static str, pub detail: &'static str, pub body: &'static str, pub reply: &'static str }

const fn ep(method: &'static str, path: &'static str, who: &'static str, group: &'static str, summary: &'static str, detail: &'static str, body: &'static str, reply: &'static str) -> Ep { Ep { method, path, who, group, summary, detail, body, reply } }

pub const GAME: &str = r#"{"id":12,"title":"Example Game","platform":"PC (Windows)","short_description":"…","release_date":"2017-02-24","developer":"…","publisher":"…","genres":["Adventure"],"tags":["Exploration"],"art":{"cover":"/api/v1/art/<hash>","hero":"…","logo":null,"header":"…"},"screenshots":["/api/v1/art/<hash>"],"rating":88,"size":9123456789,"downloads":3,"status":"active","meta_state":"matched","created_at":1790000000}"#;

#[rustfmt::skip]
pub const API: &[Ep] = &[
  ep("GET","/server","anyone","Server","Server name, version and whether setup is needed","Use this to check an address before signing in.","",r#"{"app":"alexandarr","api":1,"name":"Alexandarr","version":"0.1.0","setup_required":false,"client_repo":"https://github.com/FrameEnder/Alexandarr"}"#),
  ep("GET","/openapi.json","anyone","Server","This reference as OpenAPI 3.1","","",r#"{"openapi":"3.1.0"}"#),
  ep("POST","/setup","anyone","Server","Create the first admin","Works once. The setup code is printed in the server's log on first start.",r#"{"code":"ABCD2345","username":"bob","password":"at least 8 characters"}"#,r#"{"user":{"id":1,"username":"bob","role":"admin"}}"#),
  ep("POST","/auth/login","anyone","Account","Sign in with a password","With \"want\":\"key\" the reply holds a new API key for an app. Without it, the reply sets a session cookie for the web page. Eight wrong passwords block that address and name for 15 minutes.",r#"{"username":"bob","password":"…","want":"key","device":"Living room PC"}"#,r#"{"user":{"id":1,"username":"bob","role":"admin"},"api_key":"alx_…"}"#),
  ep("POST","/auth/logout","user","Account","End this session or revoke the key in use","","",r#"{"ok":true}"#),
  ep("GET","/me","user","Account","Who this key belongs to","","",r#"{"id":1,"username":"bob","role":"admin","created_at":1790000000,"session":false,"ra_user":"Bob_RA","ra_enabled":true}"#),
  ep("POST","/me/password","user","Account","Change your password","Other web sessions end. API keys keep working.",r#"{"current_password":"…","new_password":"…"}"#,r#"{"ok":true}"#),
  ep("GET","/me/keys","user","Account","List your API keys","Only the first characters are shown. A full key is shown once, when it is made.","",r#"[{"id":3,"name":"Phone","prefix":"alx_Ab3dEf","created_at":1790000000,"last_used_at":1790000100,"current":true}]"#),
  ep("POST","/me/keys","user","Account","Create an API key","",r#"{"name":"Phone"}"#,r#"{"id":3,"name":"Phone","api_key":"alx_…"}"#),
  ep("DELETE","/me/keys/{id}","user","Account","Revoke one of your API keys","","",r#"{"ok":true}"#),
  ep("GET","/home","user","Catalog","Everything on the front page","for_you holds recommendations as /recommendations gives them; shelves holds the curated shelves.","",r#"{"total":120,"featured":[],"recent":[],"popular":[],"top_rated":[],"for_you":{"because":["Roguelike"],"games":[]},"genres":[{"name":"RPG","count":14,"art":"…"}],"tags":[],"platforms":[]}"#),
  ep("GET","/games","user","Catalog","Search and filter games","Query: q (text), tags, genres, features (comma separated, all must match), platform (comma separated, any), from and to (release date), sort (relevance, added, title, release, popular, rating, size), page, per_page (up to 100), meta (pending, matched, review, unmatched, error). Admins can add status (active, hidden, any). When nothing matches as typed, close spellings are returned.","",r#"{"total":1,"page":1,"per_page":30,"games":[],"facets":{"tags":[{"name":"Roguelike","count":9}],"genres":[],"features":[],"platforms":[]}}"#),
  ep("GET","/games/suggest","user","Catalog","Suggestions while typing","Query: q.","",r#"{"games":[],"tags":[{"name":"Roguelike","count":9}]}"#),
  ep("GET","/games/random","user","Catalog","One random game you haven't downloaded","","",GAME),
  ep("GET","/games/{id}","user","Catalog","One listing in full","Adds description, requirements, website, links, features, all screenshots, trailers (each with a play address), locked fields, every version, and mine: your favorite, played, not interested and downloaded state and the collections it is in. ra is the RetroAchievements game it matched, or null. Each version has check: its No-Intro or Redump state (verified, partial, unmatched, unknown, packed, none or pending), with the list's name for it. Opening a listing counts as looking at it for recommendations and the discovery queue, unless the query has peek=true.","",GAME),
  ep("GET","/games/{id}/related","user","Catalog","Games most like this one","Ranked by shared tags, genres, developer, platform and era, and by how often people have both.","","[]"),
  ep("GET","/recommendations","user","For you","Games picked for you","Built from your downloads, favorites, played games, collections and the pages you keep opening, compared with what everyone else has. Each game carries reason.text and reason.tags. Query: limit (up to 60), queue (true for a discovery queue that skips games you looked at in the last 30 days), skip (comma separated ids).","",r#"{"games":[{"id":12,"title":"Example Game","reason":{"text":"Because you favorited Hades","tags":["Roguelike"]}}],"taste":["Roguelike","Action"]}"#),
  ep("PUT","/games/{id}/marks/{kind}","user","Library","Mark a game","kind: favorite, played or ignored (not interested, kept out of recommendations). Favorite and ignored replace each other.","",r#"{"favorite":true,"played":false,"ignored":false,"downloaded":true,"collections":[3]}"#),
  ep("DELETE","/games/{id}/marks/{kind}","user","Library","Remove a mark","","",r#"{"favorite":false,"played":false,"ignored":false,"downloaded":true,"collections":[]}"#),
  ep("GET","/library","user","Library","Your library at a glance","Counts for each section and your collections with their first games.","",r#"{"counts":{"favorite":4,"played":10,"ignored":1,"downloaded":22},"collections":[{"id":3,"name":"Couch co-op","count":6,"updated_at":1790000000,"games":[]}]}"#),
  ep("GET","/games/{id}/achievements","user","RetroAchievements","A game's achievements","enabled is false until an admin adds a RetroAchievements key. game is null when the game isn't on RetroAchievements. With your RetroAchievements username saved, each achievement has earned and hardcore dates and user sums up your progress. Badges come through /ra/media.","",r#"{"enabled":true,"game":{"id":900,"title":"Example","console":"Game Boy Advance","icon":"/api/v1/ra/media/Images/1.png","total":12,"points":100,"players":5000,"url":"https://retroachievements.org/game/900"},"achievements":[{"id":1,"title":"First steps","description":"Finish the first level","points":5,"type":"progression","badge":"/api/v1/ra/media/Badge/1.png","locked":"/api/v1/ra/media/Badge/1_lock.png","earned":"2026-12-01 10:00:00","hardcore":null,"rarity":61.2}],"user":{"username":"Bob_RA","earned":4,"hardcore":0,"points":20},"username":"Bob_RA"}"#),
  ep("PUT","/me/retroachievements","user","RetroAchievements","Save your RetroAchievements username","Checked against RetroAchievements when a key is set. An empty username removes it.",r#"{"username":"Bob_RA"}"#,r#"{"username":"Bob_RA","profile":{"points":1200,"picture":"/api/v1/ra/media/UserPic/Bob_RA.png","motto":""}}"#),
  ep("GET","/ra/media/{*path}","user","RetroAchievements","A RetroAchievements badge or picture","Paths under Badge/, Images/ or UserPic/.","","(image)"),
  ep("GET","/admin/dumps","admin","Verified dumps","How the archive compares with the No-Intro and Redump lists","sets lists the lists held, counts how many versions are in each state (verified, partial, unmatched, unknown, packed, none, pending), and unmatched names up to 200 versions that didn't match. Each version's check is also on the listing.","",r#"{"sets":[{"system":"Nintendo - Game Boy Advance","source":"no-intro","version":"2026.11.14","entries":3500,"fetched_at":1790000000}],"counts":{"verified":40,"unmatched":2,"pending":0},"unmatched":[{"game_id":12,"title":"Example","platform":"Game Boy Advance","version_id":20,"label":"","state":"unmatched"}]}"#),
  ep("POST","/admin/dumps/refresh","admin","Verified dumps","Fetch the lists again","Fetches the libretro database's No-Intro and Redump lists for every system in the archive, then checks everything again.","",r#"{"ok":true}"#),
  ep("POST","/admin/dumps/lists","admin","Verified dumps","Add official lists","The body is a No-Intro or Redump .dat file (XML or clrmamepro), or a ZIP of them. Each is matched to a system by the name in its header.","(file)",r#"{"added":[{"system":"Nintendo - Game Boy Advance","entries":3500,"platforms":["Game Boy Advance"]}],"skipped":[]}"#),
  ep("GET","/library/games","user","Library","Your games, for a side list","Every game you favorited, played, hid, downloaded or put in a collection, by name, with what you did with it. Query: all=true for every game in the archive.","",r#"{"games":[{"id":12,"title":"Example Game","platform":"PC (Windows)","art":{"cover":"/api/v1/art/<hash>","header":null,"hero":null,"logo":null},"favorite":true,"played":false,"ignored":false,"downloaded_at":1790000000,"collections":[3],"viewed_at":1790000100,"size":9123456789}],"collections":[{"id":3,"name":"Couch co-op"}]}"#),
  ep("GET","/library/{name}","user","Library","One section of your library","name: favorite, played, ignored or downloaded. Query: page, per_page (up to 200). Newest first.","",r#"{"total":4,"page":1,"per_page":60,"games":[]}"#),
  ep("GET","/collections","user","Library","Your collections","","",r#"[{"id":3,"name":"Couch co-op","count":6,"updated_at":1790000000,"games":[]}]"#),
  ep("POST","/collections","user","Library","Create a collection","game_id is optional and puts that game in it straight away.",r#"{"name":"Couch co-op","game_id":12}"#,r#"{"id":3,"name":"Couch co-op"}"#),
  ep("GET","/collections/{id}","user","Library","One of your collections","","",r#"{"id":3,"name":"Couch co-op","games":[]}"#),
  ep("PATCH","/collections/{id}","user","Library","Rename a collection","",r#"{"name":"Party games"}"#,r#"{"id":3,"name":"Party games"}"#),
  ep("DELETE","/collections/{id}","user","Library","Delete a collection","The games stay in the archive.","",r#"{"ok":true}"#),
  ep("PUT","/collections/{id}/games/{game}","user","Library","Add a game to a collection","","",r#"{"collections":[3]}"#),
  ep("DELETE","/collections/{id}/games/{game}","user","Library","Take a game out of a collection","","",r#"{"collections":[]}"#),
  ep("GET","/shelves","user","Shelves","The curated shelves on the front page","In order, each with its first 12 games. Shelves with no games are only listed for moderators.","",r#"[{"id":1,"title":"Couch classics","note":"","rule":null,"games":[]}]"#),
  ep("POST","/shelves","mod","Shelves","Create a shelf","rule is null for a hand-picked shelf (then send games, in order), or a search it fills itself from with the same fields /games takes: q, tags, genres, features, platform, from, to, and sort (added, title, release, popular, rating or random).",r#"{"title":"Couch classics","note":"","rule":{"features":"Local Co-op","sort":"rating"}}"#,r#"{"id":1,"title":"Couch classics","note":"","rule":{"features":"Local Co-op","sort":"rating"},"games":[]}"#),
  ep("POST","/shelves/order","mod","Shelves","Set the order of the shelves","",r#"{"ids":[2,1]}"#,r#"{"ok":true}"#),
  ep("GET","/shelves/{id}","user","Shelves","One shelf with up to 200 games","","",r#"{"id":1,"title":"Couch classics","note":"","rule":null,"games":[]}"#),
  ep("PATCH","/shelves/{id}","mod","Shelves","Change a shelf","Send only what changes: title, note, rule, games.",r#"{"games":[12,40,7]}"#,r#"{"id":1,"title":"Couch classics","note":"","rule":null,"games":[]}"#),
  ep("DELETE","/shelves/{id}","mod","Shelves","Delete a shelf","","",r#"{"ok":true}"#),
  ep("PUT","/shelves/{id}/games/{game}","mod","Shelves","Add a game to the end of a hand-picked shelf","","",r#"{"ok":true}"#),
  ep("DELETE","/shelves/{id}/games/{game}","mod","Shelves","Take a game off a hand-picked shelf","","",r#"{"ok":true}"#),
  ep("GET","/trailers/steam/{*path}","user","Catalog","Play a Steam trailer through the server","The play address of a Steam trailer in a listing. Playlists come back pointing here; video passes Range through for seeking.","","(video)"),
  ep("PATCH","/games/{id}","editor","Listings","Edit a listing","Send only the fields to change: title, short_description, description, developer, publisher, release_date, website, requirements, platform, genres, tags, features, cover, hero, logo, header, screenshots, trailers (a list of {source: steam or youtube, src: a YouTube link or the Steam path, title}), locked. Edited fields are locked, so later lookups leave them alone. Set locked to change that.",r#"{"short_description":"…","tags":["Metroidvania","Hand-drawn"]}"#,GAME),
  ep("GET","/games/{id}/history","user","Listings","Past changes to a listing","","",r#"[{"id":7,"at":1790000000,"by":"bob","summary":"Edited tags"}]"#),
  ep("POST","/games/{id}/history/{rev}/restore","editor","Listings","Undo back to before a change","","",GAME),
  ep("GET","/games/{id}/identify","editor","Listings","Search the databases for a match","Query: q (leave empty to use the current title).","",r#"{"query":"Example","candidates":[{"provider":"steam","id":"1234","title":"Example Game","year":"2017","thumb":"…","score":1.0}],"errors":{}}"#),
  ep("POST","/games/{id}/identify","editor","Listings","Choose the right match","The listing is refilled in the background. Watch meta_state. replace_edits also overwrites fields people have edited.",r#"{"provider":"steam","id":"1234","replace_edits":false}"#,r#"{"ok":true}"#),
  ep("POST","/games/{id}/refresh","editor","Listings","Look the game up again","","",r#"{"ok":true}"#),
  ep("GET","/games/{id}/art","editor","Listings","Alternative artwork from every database","","",r#"[{"kind":"cover","url":"https://…","thumb":"https://…","source":"Steam"}]"#),
  ep("POST","/games/{id}/art","editor","Listings","Use a piece of that artwork","kind is cover, hero, logo, header or screenshots.",r#"{"kind":"cover","url":"https://…"}"#,GAME),
  ep("PUT","/games/{id}/art/{kind}","editor","Listings","Upload your own artwork","The body is the image itself: JPEG, PNG, WebP or GIF, up to 25 MB.","(image)",GAME),
  ep("GET","/art/{hash}","user","Listings","An image","Query: w (a width in pixels) for a smaller copy.","","(image)"),
  ep("GET","/art-preview","user","Listings","Show a database image through this server","Query: url, as given by the artwork and identify lists.","","(image)"),
  ep("PUT","/games/{id}/status","admin","Listings","Hide a game or show it again",r#"Hidden games are visible only to admins."#,r#"{"status":"hidden"}"#,r#"{"ok":true}"#),
  ep("DELETE","/games/{id}","admin","Listings","Delete a game and its files","This can't be undone.","",r#"{"ok":true}"#),
  ep("POST","/uploads","user","Uploads","Start an upload","List every file first. kind is file or folder. title, label and platform are optional; game_id adds a new version to an existing game. Reply: an upload id and the chunk size.",r#"{"name":"Example Game","kind":"folder","files":[{"path":"bin/game.exe","size":1048576,"exec":false}],"dirs":["saves"],"title":"","label":"v1.2","platform":"","game_id":null}"#,r#"{"id":"k3…","chunk_size":8388608,"size":1048576,"received":0,"file_count":1,"have":[]}"#),
  ep("GET","/uploads","user","Uploads","Your unfinished uploads","","",r#"[{"id":"k3…","name":"Example Game","size":1048576,"received":0}]"#),
  ep("POST","/uploads/check","user","Uploads","Find out which files the archive already has","Compares by name and size. The reply lists positions in the list you sent. Useful before sending a batch.",r#"{"files":[{"name":"Example Quest (USA).sfc","size":524288}]}"#,r#"{"known":[0]}"#),
  ep("GET","/uploads/{id}","user","Uploads","What has arrived, for resuming","have lists runs of stored chunks as [file, first chunk, count].","",r#"{"id":"k3…","have":[[0,0,12]]}"#),
  ep("POST","/uploads/{id}/chunks","user","Uploads","Send chunks","The body is any number of frames. Each frame is a 44-byte header and then the data. Header, big endian: file index (4 bytes), chunk index (4), length (4), SHA-256 (32). Pack many small files into one request and run several requests at once. Chunks whose hash doesn't match are listed in bad: send those again. Unfinished uploads are kept for 30 days.","(frames)",r#"{"stored":16,"bad":[]}"#),
  ep("POST","/uploads/{id}/complete","user","Uploads","Finish and create the listing","Answers 409 with code incomplete if chunks are missing.","",r#"{"game_id":12,"version_id":30,"new_game":true}"#),
  ep("DELETE","/uploads/{id}","user","Uploads","Cancel an upload","","",r#"{"ok":true}"#),
  ep("GET","/versions/{id}/manifest","user","Downloads","Every file of a version with its hashes","hashes is the SHA-256 of each chunk, joined, in hex. Add start=1 when a download begins, so it is counted.","",r#"{"version_id":30,"game_id":12,"name":"Example Game","kind":"folder","size":1048576,"chunk_size":8388608,"dirs":[],"files":[{"path":"bin/game.exe","size":1048576,"exec":false,"hashes":"…"}]}"#),
  ep("POST","/versions/{id}/chunks","user","Downloads","Get chunks","Answers with frames in the order asked for, in the same format as uploads. Check each hash, and ask again for any that differ. Up to 8192 chunks and 256 MB per request.",r#"{"chunks":[[0,0],[0,1]]}"#,"(frames)"),
  ep("GET","/versions/{id}/files/{index}","user","Downloads","One file over plain HTTP","Supports Range, so browsers, curl and download managers can resume.","","(file)"),
  ep("GET","/versions/{id}/archive.zip","user","Downloads","The whole version as one ZIP","Uncompressed ZIP64, made while it is sent. It can't be resumed; use chunks for that.","","(zip)"),
  ep("POST","/versions/{id}/verify","admin","Downloads","Check stored files against their hashes","Reads every byte, so large games take a while.","",r#"{"ok":true,"damaged":[]}"#),
  ep("DELETE","/versions/{id}","admin","Downloads","Delete one version and its files","","",r#"{"ok":true}"#),
  ep("POST","/games/{id}/flags","mod","Moderation","Flag an upload for the admins","reason is not_owned, malware, broken, wrong_listing, duplicate, inappropriate or other.",r#"{"reason":"broken","note":"The installer stops at 40%"}"#,r#"{"id":4}"#),
  ep("GET","/flags","mod","Moderation","All flags, open ones first","","",r#"[{"id":4,"game_id":12,"game_title":"Example Game","reason":"broken","status":"open","reporter":"mia","uploader":"sam"}]"#),
  ep("POST","/flags/{id}/resolve","admin","Moderation","Act on a flag","action is dismiss, hide or delete.",r#"{"action":"hide","note":"","suspend_uploader":false}"#,r#"{"ok":true}"#),
  ep("GET","/admin/users","admin","Administration","List accounts","","",r#"[{"id":2,"username":"mia","role":"mod","disabled":false,"uploads":4}]"#),
  ep("POST","/admin/users","admin","Administration","Create an account","The reply holds the account's first API key, shown only now.",r#"{"username":"sam","password":"…","role":"user"}"#,r#"{"id":3,"username":"sam","role":"user","api_key":"alx_…"}"#),
  ep("PATCH","/admin/users/{id}","admin","Administration","Change a role, suspend, or set a new password","",r#"{"role":"mod","disabled":false}"#,r#"{"ok":true}"#),
  ep("DELETE","/admin/users/{id}","admin","Administration","Delete an account","Their uploads stay in the catalog.","",r#"{"ok":true}"#),
  ep("GET","/admin/users/{id}/keys","admin","Administration","List an account's API keys","","","[]"),
  ep("DELETE","/admin/users/{id}/keys","admin","Administration","Revoke all of an account's keys and sessions","","",r#"{"revoked":2}"#),
  ep("GET","/admin/settings","admin","Administration","Read settings","Database keys are never returned, only whether they are set.","",r#"{"server_name":"Alexandarr","edit_policy":"everyone","igdb_client_id_set":false}"#),
  ep("PATCH","/admin/settings","admin","Administration","Change settings","server_name, edit_policy (everyone or uploader), client_repo, igdb_client_id, igdb_client_secret, steamgriddb_key, rawg_key. Send an empty key to remove it.",r#"{"steamgriddb_key":"…"}"#,r#"{"server_name":"Alexandarr"}"#),
  ep("POST","/admin/providers/{name}/test","admin","Administration","Try a game database","name is steam, gog, igdb, rawg or steamgriddb.","",r#"{"ok":true,"message":"Working: 10 results."}"#),
  ep("GET","/admin/stats","admin","Administration","Totals, disk space and certificate fingerprint","","",r#"{"games":120,"bytes":912345678900,"disk_free":4000000000000}"#),
  ep("GET","/admin/audit","admin","Administration","Recent activity","","",r#"[{"by":"bob","action":"create_user","detail":"sam (user)","at":1790000000}]"#),
];

pub fn openapi() -> Value {
    let mut paths = Map::new();
    let ex = |s: &str| -> Value {
        if s.starts_with('(') { return json!({"application/octet-stream": {"schema": {"type": "string", "format": "binary", "description": s.trim_matches(|c| c == '(' || c == ')')}}}); }
        json!({"application/json": {"example": serde_json::from_str::<Value>(s).unwrap_or(Value::Null)}})
    };
    for e in API {
        let params: Vec<Value> = e.path.split('/').filter_map(|s| s.strip_prefix('{')?.strip_suffix('}')).map(|n| json!({"name": n, "in": "path", "required": true, "schema": {"type": "string"}})).collect();
        let mut o = json!({"tags": [e.group], "summary": e.summary, "description": e.detail, "parameters": params, "x-access": e.who,
            "responses": {"200": {"description": "Success", "content": ex(e.reply)}, "default": {"description": "Error", "content": {"application/json": {"example": {"error": {"code": "not_found", "message": "That game was not found."}}}}}}});
        if !e.body.is_empty() { o["requestBody"] = json!({"required": true, "content": ex(e.body)}); }
        if e.who == "anyone" { o["security"] = json!([]); }
        let p = paths.entry(format!("/api/v1{}", e.path)).or_insert_with(|| json!({}));
        p[e.method.to_lowercase()] = o;
    }
    json!({"openapi": "3.1.0", "info": {"title": "Alexandarr", "version": env!("CARGO_PKG_VERSION"), "description": "Send an API key as `Authorization: Bearer alx_…`. Access levels: user < mod < admin. \"editor\" means an admin, the uploader, or anyone signed in, depending on the server's edit_policy. Errors are always {\"error\":{\"code\",\"message\"}}. Times are Unix seconds."},
        "security": [{"apiKey": []}], "components": {"securitySchemes": {"apiKey": {"type": "http", "scheme": "bearer"}}}, "paths": paths})
}
