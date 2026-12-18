//! One client for every game database. Steam, GOG, Hasheous, libretro and Wikipedia need no key.
use super::names::{self, html_to_text, iso_date};
use crate::error::Res;
use anyhow::{anyhow, bail, Result};
use parking_lot::Mutex;
use percent_encoding::{utf8_percent_encode, AsciiSet, NON_ALPHANUMERIC};
use serde::Serialize;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Arc, time::Duration};

const SEG: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'(').remove(b')');
/// Artwork is only ever fetched from these hosts, so the server can't be sent elsewhere.
const ART_HOSTS: &[&str] = &["steamstatic.com", "gog-statics.com", "igdb.com", "steamgriddb.com", "rawg.io", "ytimg.com"];

#[derive(Default, Clone, Debug, Serialize)]
pub struct Details {
    pub provider: String, pub id: String, pub title: String, pub short: String, pub description: String,
    pub developer: String, pub publisher: String, pub release_date: String, pub website: String, pub requirements: String,
    pub rating: Option<i64>, pub genres: Vec<String>, pub tags: Vec<String>, pub features: Vec<String>, pub platforms: Vec<String>,
    /// (label, address)
    pub links: Vec<(String, String)>,
    pub cover: Vec<String>, pub hero: Vec<String>, pub logo: Vec<String>, pub header: Vec<String>, pub shots: Vec<String>,
    pub trailers: Vec<Trailer>,
}

/// `source` is steam (src is a path under Steam's trailer store) or youtube (src is the video id).
#[derive(Default, Clone, Debug, Serialize, serde::Deserialize, PartialEq)]
pub struct Trailer { pub source: String, pub src: String, pub title: String, #[serde(default)] pub thumb: String }

pub const STEAM_VIDEO: &str = "https://video.akamai.steamstatic.com/store_trailers/";

/// A path inside Steam's trailer store, as the proxy accepts it.
pub fn steam_video_path(u: &str) -> Option<String> {
    let p = u.split(['?', '#']).next()?;
    let p = ["https://video.akamai.steamstatic.com/store_trailers/", "https://video.fastly.steamstatic.com/store_trailers/", "https://video.cloudflare.steamstatic.com/store_trailers/", "https://cdn.akamai.steamstatic.com/steam/apps/"]
        .iter().find_map(|b| p.strip_prefix(b)).unwrap_or(p);
    let ok = !p.is_empty() && p.len() < 400 && !p.contains("..") && !p.starts_with('/') && p.chars().all(|c| c.is_ascii_alphanumeric() || "/_.-".contains(c));
    ok.then(|| p.to_string())
}

/// A YouTube video id from an address or a bare id.
pub fn youtube_id(s: &str) -> Option<String> {
    let s = s.trim();
    let id = if let Ok(u) = url::Url::parse(s) {
        let h = u.host_str()?.trim_start_matches("www.").trim_start_matches("m.").to_string();
        match h.as_str() {
            "youtu.be" => u.path().trim_start_matches('/').split('/').next()?.to_string(),
            "youtube.com" | "youtube-nocookie.com" | "music.youtube.com" => u.query_pairs().find(|(k, _)| k == "v").map(|(_, v)| v.to_string())
                .or_else(|| { let mut p = u.path_segments()?; match p.next()? { "embed" | "shorts" | "live" | "v" => p.next().map(String::from), _ => None } })?,
            _ => return None,
        }
    } else { s.to_string() };
    (id.len() == 11 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then_some(id)
}

fn steam_movies(v: &Value) -> Vec<Trailer> {
    let mut list: Vec<&Value> = v.as_array().into_iter().flatten().collect();
    // Steam marks the trailers it shows first.
    list.sort_by_key(|m| m["highlight"] != true);
    list.into_iter().filter_map(|m| {
        let src = m["hls_h264"].as_str().or(m["mp4"]["480"].as_str()).or(m["mp4"]["max"].as_str()).and_then(steam_video_path)?;
        Some(Trailer { source: "steam".into(), src, title: st(&m["name"]), thumb: st(&m["thumbnail"]) })
    }).take(6).collect()
}

fn igdb_videos(v: &Value) -> Vec<Trailer> {
    v.as_array().into_iter().flatten().filter_map(|x| {
        let id = youtube_id(x["video_id"].as_str()?)?;
        Some(Trailer { source: "youtube".into(), thumb: format!("https://i.ytimg.com/vi/{id}/hqdefault.jpg"), src: id, title: st(&x["name"]) })
    }).take(6).collect()
}

#[derive(Clone, Debug, Serialize)]
pub struct Candidate { pub provider: String, pub id: String, pub title: String, pub year: String, pub thumb: String, pub score: f64 }

#[derive(Clone, Debug, Serialize)]
pub struct ArtOption { pub kind: &'static str, pub url: String, pub thumb: String, pub source: &'static str }

#[derive(Clone)]
pub struct Providers {
    pub http: reqwest::Client,
    pub igdb: Option<(String, String)>,
    pub sgdb: Option<String>,
    pub rawg: Option<String>,
    cache: Arc<Cache>,
}

#[derive(Default)]
struct Cache { igdb_token: Mutex<Option<(String, String, i64)>>, steam_tags: Mutex<HashMap<u64, String>>, libretro: Mutex<HashMap<String, Arc<Vec<String>>>> }

fn enc(s: &str) -> String { utf8_percent_encode(s, SEG).to_string() }
fn st(v: &Value) -> String { v.as_str().unwrap_or("").trim().to_string() }
fn names_of(v: &Value, k: &str) -> Vec<String> { v.as_array().into_iter().flatten().map(|x| st(&x[k])).filter(|s| !s.is_empty()).collect() }

pub fn art_host_ok(u: &url::Url) -> bool {
    if u.scheme() == "https" && u.host_str() == Some("raw.githubusercontent.com") { return u.path().starts_with("/libretro-thumbnails/"); }
    u.scheme() == "https" && u.host_str().is_some_and(|h| ART_HOSTS.iter().any(|a| h == *a || h.ends_with(&format!(".{a}"))))
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(concat!("Alexandarr/", env!("CARGO_PKG_VERSION"), " (+https://github.com/FrameEnder/Alexandarr)"))
        .timeout(Duration::from_secs(30)).connect_timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::limited(4)).build().expect("http client")
}

impl Providers {
    pub fn new(http: reqwest::Client) -> Self { Self { http, igdb: None, sgdb: None, rawg: None, cache: Default::default() } }

    async fn json(&self, req: reqwest::RequestBuilder) -> Result<Value> {
        let r = req.send().await?;
        let s = r.status();
        if !s.is_success() { bail!("{} answered {s}", r.url().host_str().unwrap_or("?")); }
        Ok(r.json().await?)
    }
    async fn get(&self, u: impl AsRef<str>) -> Result<Value> { self.json(self.http.get(u.as_ref())).await }

    pub async fn image(&self, u: &str) -> Result<Vec<u8>> {
        let b = self.image_once(u).await?;
        // In the libretro repositories, a game that shares another's picture holds only that file's name.
        if b.len() < 400 && u.starts_with("https://raw.githubusercontent.com/") {
            if let Some(name) = std::str::from_utf8(&b).ok().map(str::trim).filter(|t| t.ends_with(".png")) {
                let (dir, _) = u.rsplit_once('/').unwrap_or((u, ""));
                return self.image_once(&format!("{dir}/{}", enc(name.rsplit('/').next().unwrap_or(name)))).await;
            }
        }
        Ok(b)
    }

    async fn image_once(&self, u: &str) -> Result<Vec<u8>> {
        let url = url::Url::parse(u)?;
        if !art_host_ok(&url) { bail!("artwork host not allowed"); }
        let r = self.http.get(url).send().await?.error_for_status()?;
        if !art_host_ok(r.url()) { bail!("artwork redirected to a host that isn't allowed"); }
        let mut out = vec![];
        let mut r = r;
        while let Some(c) = r.chunk().await? {
            if out.len() + c.len() > crate::art::MAX_BYTES { bail!("artwork is too large"); }
            out.extend_from_slice(&c);
        }
        Ok(out)
    }

    /// Only the trailers, for listings matched before trailers were looked up.
    pub async fn trailers(&self, provider: &str, id: &str) -> Result<Vec<Trailer>> {
        let n: u64 = id.parse()?;
        match provider {
            "steam" => { let v = self.get(format!("https://store.steampowered.com/api/appdetails?appids={n}&filters=movies")).await?; Ok(steam_movies(&v[n.to_string()]["data"]["movies"])) }
            "igdb" if self.igdb.is_some() => { let v = self.igdb_query(format!("fields videos.video_id,videos.name; where id = {n};")).await?; Ok(igdb_videos(&v[0]["videos"])) }
            _ => Ok(vec![]),
        }
    }

    /// Streams a file from Steam's trailer store. `range` is passed on so players can seek.
    pub async fn steam_video(&self, path: &str, range: Option<&str>) -> Result<reqwest::Response> {
        let mut q = self.http.get(format!("{STEAM_VIDEO}{path}")).timeout(Duration::from_secs(900));
        if let Some(r) = range { q = q.header(reqwest::header::RANGE, r); }
        let r = q.send().await?;
        if r.url().host_str().is_none_or(|h| !h.ends_with(".steamstatic.com")) { bail!("the trailer moved to a host that isn't allowed"); }
        Ok(r)
    }

    pub fn enabled(&self) -> Vec<&'static str> {
        let mut v = vec!["steam", "gog"];
        if self.igdb.is_some() { v.push("igdb"); }
        if self.rawg.is_some() { v.push("rawg"); }
        v.push("wikipedia");
        v
    }

    pub async fn search(&self, provider: &str, q: &str, platform: &str) -> Result<Vec<Candidate>> {
        let mut v = match provider {
            "steam" => self.steam_search(q).await,
            "gog" => self.gog_search(q).await,
            "igdb" => self.igdb_search(q, platform).await,
            "rawg" => self.rawg_search(q).await,
            "wikipedia" => self.wiki_search(q).await,
            _ => bail!("unknown provider {provider}"),
        }?;
        for c in &mut v { c.score = names::similarity(q, &c.title); }
        v.retain(|c| c.score > 0.25);
        Ok(v)
    }

    pub async fn details(&self, provider: &str, id: &str) -> Result<Details> {
        match provider {
            "steam" => self.steam(id).await,
            "gog" => self.gog(id).await,
            "igdb" => self.igdb(id).await,
            "rawg" => self.rawg(id).await,
            "wikipedia" => self.wiki(id).await,
            _ => bail!("unknown provider {provider}"),
        }
    }

    // ---- Steam ----
    async fn steam_search(&self, q: &str) -> Result<Vec<Candidate>> {
        let v = self.get(format!("https://store.steampowered.com/api/storesearch/?term={}&l=english&cc=US", enc(q))).await?;
        Ok(v["items"].as_array().into_iter().flatten().filter(|i| i["type"] == "app" || i["type"].is_null()).filter_map(|i| Some(Candidate {
            provider: "steam".into(), id: i["id"].as_u64()?.to_string(), title: st(&i["name"]), year: String::new(), thumb: st(&i["tiny_image"]), score: 0.0 })).collect())
    }

    async fn steam_tag_names(&self) -> HashMap<u64, String> {
        let have = self.cache.steam_tags.lock().clone();
        if !have.is_empty() { return have; }
        let Ok(v) = self.get("https://store.steampowered.com/tagdata/populartags/english").await else { return have };
        let m: HashMap<u64, String> = v.as_array().into_iter().flatten().filter_map(|t| Some((t["tagid"].as_u64()?, st(&t["name"])))).collect();
        *self.cache.steam_tags.lock() = m.clone();
        m
    }

    async fn steam(&self, id: &str) -> Result<Details> {
        let id: u64 = id.parse()?;
        let v = self.get(format!("https://store.steampowered.com/api/appdetails?appids={id}&l=english&cc=US")).await?;
        let d = &v[id.to_string()]["data"];
        if d.is_null() { bail!("Steam has no public page for app {id}"); }
        let mut o = Details { provider: "steam".into(), id: id.to_string(), title: st(&d["name"]), short: names::unescape(&st(&d["short_description"])), ..Default::default() };
        o.description = html_to_text(d["about_the_game"].as_str().filter(|s| !s.is_empty()).or(d["detailed_description"].as_str()).unwrap_or(""));
        let join = |v: &Value| v.as_array().into_iter().flatten().filter_map(|x| x.as_str()).collect::<Vec<_>>().join(", ");
        o.developer = join(&d["developers"]);
        o.publisher = join(&d["publishers"]);
        if d["release_date"]["coming_soon"] != true { o.release_date = iso_date(&st(&d["release_date"]["date"])); }
        o.website = st(&d["website"]);
        o.rating = d["metacritic"]["score"].as_i64();
        o.genres = names_of(&d["genres"], "description");
        o.genres.retain(|g| g != "Free To Play" && g != "Early Access");
        o.features = names_of(&d["categories"], "description");
        o.features.retain(|f| !["Steam", "Remote Play", "Family Sharing", "Valve", "In-App", "Commentary", "Profile", "Stats", "HDR"].iter().any(|x| f.contains(x)));
        for (k, n) in [("windows", "PC (Windows)"), ("linux", "Linux"), ("mac", "macOS")] { if d["platforms"][k] == true { o.platforms.push(n.into()); } }
        o.requirements = [("minimum", "Minimum"), ("recommended", "Recommended")].iter().map(|(k, n)| (n, html_to_text(d["pc_requirements"][k].as_str().unwrap_or("")))).filter(|s| !s.1.is_empty())
            .map(|(n, t)| format!("## {n}\n\n{}", t.trim_start_matches(&format!("{n}:")).trim())).collect::<Vec<_>>().join("\n\n");
        o.shots = names_of(&d["screenshots"], "path_full");
        o.trailers = steam_movies(&d["movies"]);
        o.links.push(("Steam store page".into(), format!("https://store.steampowered.com/app/{id}/")));
        let base = "https://shared.akamai.steamstatic.com/store_item_assets/";
        // Newer games keep their art under hashed names that only this call knows.
        let input = json!({"ids": [{"appid": id}], "context": {"language": "english", "country_code": "US"}, "data_request": {"include_assets": true, "include_tag_count": 20, "include_reviews": true}});
        if let Ok(v) = self.get(format!("https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json={}", enc(&input.to_string()))).await {
            let it = &v["response"]["store_items"][0];
            let a = &it["assets"];
            let fmt = st(&a["asset_url_format"]);
            let url = |k: &str| a[k].as_str().filter(|_| !fmt.is_empty()).map(|f| format!("{base}{}", fmt.replace("${FILENAME}", f)));
            o.cover.extend(["library_capsule_2x", "library_capsule"].iter().filter_map(|k| url(k)));
            o.hero.extend(["library_hero_2x", "library_hero"].iter().filter_map(|k| url(k)));
            o.logo.extend(["library_logo_2x", "library_logo", "logo_2x", "logo"].iter().filter_map(|k| url(k)));
            o.header.extend(["header_2x", "header"].iter().filter_map(|k| url(k)));
            let tags: Vec<u64> = it["tags"].as_array().into_iter().flatten().filter_map(|t| t["tagid"].as_u64()).collect();
            if !tags.is_empty() {
                let n = self.steam_tag_names().await;
                o.tags = tags.iter().filter_map(|t| n.get(t).cloned()).collect();
            }
            if o.rating.is_none() { o.rating = it["reviews"]["summary_filtered"]["percent_positive"].as_i64(); }
        }
        if o.tags.is_empty() {
            if let Ok(v) = self.get(format!("https://steamspy.com/api.php?request=appdetails&appid={id}")).await {
                let mut t: Vec<(String, i64)> = v["tags"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), v.as_i64().unwrap_or(0))).collect();
                t.sort_by_key(|x| -x.1);
                o.tags = t.into_iter().map(|x| x.0).take(20).collect();
            }
        }
        let old = format!("{base}steam/apps/{id}/");
        o.cover.extend([format!("{old}library_600x900_2x.jpg"), format!("{old}library_600x900.jpg")]);
        o.hero.push(format!("{old}library_hero.jpg"));
        o.logo.push(format!("{old}logo.png"));
        let h = st(&d["header_image"]);
        if !h.is_empty() { o.header.push(h); }
        Ok(o)
    }

    // ---- GOG ----
    async fn gog_search(&self, q: &str) -> Result<Vec<Candidate>> {
        let v = self.get(format!("https://catalog.gog.com/v1/catalog?limit=10&order=desc:score&productType=in:game,pack&query=like:{}", enc(q))).await?;
        Ok(v["products"].as_array().into_iter().flatten().map(|p| Candidate { provider: "gog".into(), id: st(&p["id"]), title: st(&p["title"]),
            year: iso_date(&st(&p["releaseDate"])).chars().take(4).collect(), thumb: st(&p["coverHorizontal"]), score: 0.0 }).filter(|c| !c.id.is_empty()).collect())
    }

    async fn gog(&self, id: &str) -> Result<Details> {
        let id: u64 = id.parse()?;
        let v = self.get(format!("https://api.gog.com/v2/games/{id}?locale=en-US")).await?;
        let e = &v["_embedded"];
        let mut o = Details { provider: "gog".into(), id: id.to_string(), title: st(&e["product"]["title"]), ..Default::default() };
        if o.title.is_empty() { bail!("GOG has no game {id}"); }
        o.description = html_to_text(v["description"].as_str().or(v["overview"].as_str()).unwrap_or(""));
        o.short = first_sentences(&html_to_text(v["overview"].as_str().unwrap_or(&o.description)), 280);
        o.developer = names_of(&e["developers"], "name").join(", ");
        o.publisher = st(&e["publisher"]["name"]);
        o.release_date = iso_date(v["_embedded"]["product"]["globalReleaseDate"].as_str().or(e["product"]["gogReleaseDate"].as_str()).unwrap_or(""));
        let tags = names_of(&e["tags"], "name");
        o.genres = tags.iter().take(3).cloned().collect();
        o.tags = tags;
        o.features = names_of(&e["features"], "name");
        o.features.retain(|f| !["Achievements", "Leaderboards", "Cloud saves", "Overlay", "In-app"].contains(&f.as_str()));
        let l = &v["_links"];
        let img = |k: &str, f: &str| l[k]["href"].as_str().map(|s| s.replace("{formatter}", f).replace("_{formatter}", ""));
        o.cover.extend(img("boxArtImage", "product_card_v2_mobile_slider_639").or(img("boxArtImage", "")));
        o.hero.extend(img("galaxyBackgroundImage", "").or(img("backgroundImage", "")));
        o.shots = e["screenshots"].as_array().into_iter().flatten().filter_map(|s| s["_links"]["self"]["href"].as_str()).map(|s| s.replace("{formatter}", "ggvgl_2x")).collect();
        if let Some(u) = l["store"]["href"].as_str() { o.links.push(("GOG store page".into(), u.into())); }
        Ok(o)
    }

    // ---- IGDB ----
    async fn igdb_query(&self, body: String) -> Result<Value> {
        let (id, secret) = self.igdb.clone().ok_or_else(|| anyhow!("IGDB has no key"))?;
        let now = crate::db::now();
        let cached = self.cache.igdb_token.lock().clone().filter(|t| t.1 == id && t.2 > now + 60).map(|t| t.0);
        let token = match cached {
            Some(t) => t,
            None => {
                let v = self.json(self.http.post("https://id.twitch.tv/oauth2/token").form(&[("client_id", id.as_str()), ("client_secret", &secret), ("grant_type", "client_credentials")])).await?;
                let t = st(&v["access_token"]);
                if t.is_empty() { bail!("Twitch rejected the IGDB key"); }
                *self.cache.igdb_token.lock() = Some((t.clone(), id.clone(), now + v["expires_in"].as_i64().unwrap_or(3600)));
                t
            }
        };
        self.json(self.http.post("https://api.igdb.com/v4/games").header("Client-ID", id).bearer_auth(token).body(body)).await
    }

    async fn igdb_search(&self, q: &str, platform: &str) -> Result<Vec<Candidate>> {
        let q = q.replace(['"', '\\', ';'], " ");
        let w = names::platform_info(platform).map(|p| format!(" where platforms = ({});", p.1)).unwrap_or_default();
        let ask = |w: &str| self.igdb_query(format!("search \"{q}\"; fields name,first_release_date,cover.image_id;{w} limit 15;"));
        let mut v = ask(&w).await?;
        // IGDB doesn't list every game under every console it came out on.
        if v.as_array().is_some_and(|a| a.is_empty()) && !w.is_empty() { v = ask("").await?; }
        Ok(v.as_array().into_iter().flatten().filter_map(|g| Some(Candidate { provider: "igdb".into(), id: g["id"].as_u64()?.to_string(), title: st(&g["name"]),
            year: unix_date(&g["first_release_date"]).chars().take(4).collect(), thumb: g["cover"]["image_id"].as_str().map(|i| format!("https://images.igdb.com/igdb/image/upload/t_cover_big/{i}.jpg")).unwrap_or_default(), score: 0.0 })).collect())
    }

    async fn igdb(&self, id: &str) -> Result<Details> {
        let id: u64 = id.parse()?;
        let v = self.igdb_query(format!("fields name,summary,storyline,first_release_date,genres.name,themes.name,keywords.name,game_modes.name,player_perspectives.name,platforms.name,cover.image_id,artworks.image_id,screenshots.image_id,videos.video_id,videos.name,involved_companies.company.name,involved_companies.developer,involved_companies.publisher,total_rating,url; where id = {id};")).await?;
        let g = &v[0];
        if g.is_null() { bail!("IGDB has no game {id}"); }
        let img = |i: &Value, s: &str| i["image_id"].as_str().map(|i| format!("https://images.igdb.com/igdb/image/upload/{s}/{i}.jpg"));
        let co = |k: &str| g["involved_companies"].as_array().into_iter().flatten().filter(|c| c[k] == true).map(|c| st(&c["company"]["name"])).collect::<Vec<_>>().join(", ");
        let summary = st(&g["summary"]);
        let story = st(&g["storyline"]);
        let mut tags = names_of(&g["themes"], "name");
        tags.extend(names_of(&g["player_perspectives"], "name"));
        tags.extend(names_of(&g["keywords"], "name").into_iter().take(12));
        Ok(Details {
            provider: "igdb".into(), id: id.to_string(), title: st(&g["name"]), short: first_sentences(&summary, 280),
            description: if story.is_empty() { summary } else { format!("{summary}\n\n## Story\n\n{story}") },
            developer: co("developer"), publisher: co("publisher"), release_date: unix_date(&g["first_release_date"]), rating: g["total_rating"].as_f64().map(|r| r.round() as i64),
            genres: names_of(&g["genres"], "name"), tags, features: names_of(&g["game_modes"], "name"), platforms: names_of(&g["platforms"], "name"),
            links: g["url"].as_str().map(|u| ("IGDB".to_string(), u.to_string())).into_iter().collect(),
            cover: img(&g["cover"], "t_cover_big_2x").into_iter().collect(),
            hero: g["artworks"].as_array().into_iter().flatten().filter_map(|a| img(a, "t_1080p")).take(6).collect(),
            shots: g["screenshots"].as_array().into_iter().flatten().filter_map(|a| img(a, "t_1080p")).collect(), trailers: igdb_videos(&g["videos"]), ..Default::default()
        })
    }

    // ---- RAWG ----
    async fn rawg_search(&self, q: &str) -> Result<Vec<Candidate>> {
        let k = self.rawg.as_ref().ok_or_else(|| anyhow!("RAWG has no key"))?;
        let v = self.get(format!("https://api.rawg.io/api/games?key={}&search={}&page_size=10", enc(k), enc(q))).await.map_err(|_| anyhow!("RAWG didn't answer or refused the key"))?;
        Ok(v["results"].as_array().into_iter().flatten().filter_map(|g| Some(Candidate { provider: "rawg".into(), id: g["id"].as_u64()?.to_string(), title: st(&g["name"]),
            year: st(&g["released"]).chars().take(4).collect(), thumb: st(&g["background_image"]), score: 0.0 })).collect())
    }

    async fn rawg(&self, id: &str) -> Result<Details> {
        let id: u64 = id.parse()?;
        let k = enc(self.rawg.as_ref().ok_or_else(|| anyhow!("RAWG has no key"))?);
        let e = |_| anyhow!("RAWG didn't answer or refused the key");
        let g = self.get(format!("https://api.rawg.io/api/games/{id}?key={k}")).await.map_err(e)?;
        let s = self.get(format!("https://api.rawg.io/api/games/{id}/screenshots?key={k}")).await.unwrap_or(Value::Null);
        let d = html_to_text(g["description"].as_str().unwrap_or(""));
        Ok(Details { provider: "rawg".into(), id: id.to_string(), title: st(&g["name"]), short: first_sentences(&d, 280), description: d,
            developer: names_of(&g["developers"], "name").join(", "), publisher: names_of(&g["publishers"], "name").join(", "), release_date: iso_date(&st(&g["released"])),
            website: st(&g["website"]), rating: g["metacritic"].as_i64(), genres: names_of(&g["genres"], "name"),
            tags: g["tags"].as_array().into_iter().flatten().filter(|t| t["language"] == "eng").map(|t| st(&t["name"])).take(20).collect(),
            links: vec![("RAWG".into(), format!("https://rawg.io/games/{}", st(&g["slug"])))],
            hero: g["background_image"].as_str().map(String::from).into_iter().collect(), shots: names_of(&s["results"], "image"), ..Default::default() })
    }

    // ---- Wikipedia: a description for games no store sells ----
    async fn wiki_search(&self, q: &str) -> Result<Vec<Candidate>> {
        let v = self.get(format!("https://en.wikipedia.org/w/api.php?action=query&list=search&format=json&srlimit=5&srsearch={}", enc(&format!("{q} video game")))).await?;
        Ok(v["query"]["search"].as_array().into_iter().flatten().filter_map(|p| {
            let t = st(&p["title"]);
            let about = p["snippet"].as_str().unwrap_or("").to_lowercase();
            (about.contains("game") && !t.starts_with("List of")).then(|| Candidate { provider: "wikipedia".into(), id: p["pageid"].as_u64().unwrap_or(0).to_string(),
                title: t.split(" (").next().unwrap_or(&t).to_string(), year: String::new(), thumb: String::new(), score: 0.0 })
        }).collect())
    }

    async fn wiki(&self, id: &str) -> Result<Details> {
        let id: u64 = id.parse()?;
        let v = self.get(format!("https://en.wikipedia.org/w/api.php?action=query&format=json&prop=extracts%7Cinfo&exintro=1&explaintext=1&inprop=url&pageids={id}")).await?;
        let p = &v["query"]["pages"][id.to_string()];
        let text = st(&p["extract"]);
        if text.is_empty() { bail!("Wikipedia has no text for page {id}"); }
        let t = st(&p["title"]);
        Ok(Details { provider: "wikipedia".into(), id: id.to_string(), title: t.split(" (").next().unwrap_or(&t).to_string(), short: first_sentences(&text, 280),
            description: format!("{}\n\nText from Wikipedia, CC BY-SA 4.0.", text.replace('\n', "\n\n")), links: vec![("Wikipedia".into(), st(&p["fullurl"]))], ..Default::default() })
    }

    // ---- Hasheous: what a ROM is, from its hash ----
    pub async fn hasheous(&self, md5: &str, sha1: &str) -> Result<Option<(String, Option<u64>)>> {
        let r = self.http.post("https://hasheous.org/api/v1/Lookup/ByHash").json(&json!({"mD5": md5, "shA1": sha1, "md5": md5, "sha1": sha1})).send().await?;
        if r.status() == 404 { return Ok(None); }
        let v: Value = r.error_for_status()?.json().await?;
        let name = st(&v["name"]);
        let igdb = v["metadata"].as_array().into_iter().flatten().find(|m| m["source"] == "IGDB")
            .and_then(|m| ["immutableId", "id"].iter().find_map(|k| m[k].as_u64().or_else(|| m[k].as_str().and_then(|s| s.parse().ok()))));
        Ok((!name.is_empty()).then_some((name, igdb)))
    }

    // ---- libretro thumbnails: box art for ROMs ----
    async fn libretro_list(&self, system: &str) -> Result<Arc<Vec<String>>> {
        if let Some(l) = self.cache.libretro.lock().get(system) { return Ok(l.clone()); }
        // The project keeps its images in one Git repository per system. One request lists them all.
        let repo = system.replace(' ', "_");
        let tree = |t: String| self.get(format!("https://api.github.com/repos/libretro-thumbnails/{}/git/trees/{t}", enc(&repo)));
        let mut l: Vec<String> = vec![];
        for branch in ["master", "main"] {
            let Ok(top) = tree(branch.into()).await else { continue };
            let Some(sha) = top["tree"].as_array().into_iter().flatten().find(|e| e["path"] == "Named_Boxarts").map(|e| st(&e["sha"])) else { continue };
            l = tree(sha).await?["tree"].as_array().into_iter().flatten().filter_map(|e| e["path"].as_str()?.strip_suffix(".png").map(String::from)).collect();
            break;
        }
        if l.is_empty() { bail!("no list of box art for {system}"); }
        let l = Arc::new(l);
        self.cache.libretro.lock().insert(system.into(), l.clone());
        Ok(l)
    }

    pub async fn libretro(&self, system: &str, names_: &[String]) -> Result<Option<Details>> {
        let safe = |s: &str| s.replace(['&', '*', '/', ':', '`', '<', '>', '?', '\\', '|', '"'], "_");
        let u = |k: &str, h: &str| format!("https://raw.githubusercontent.com/libretro-thumbnails/{}/HEAD/{k}/{}.png", enc(&system.replace(' ', "_")), enc(h));
        // A ROM with its standard name needs no list at all.
        let mut hit = None;
        for n in names_.iter().filter(|n| n.contains('(')).map(|n| safe(n)) {
            if self.http.head(u("Named_Boxarts", &n)).send().await?.status().is_success() { hit = Some(n); break; }
        }
        let list = if hit.is_none() { self.libretro_list(system).await? } else { Default::default() };
        let hit = hit.or_else(|| names_.iter().map(|n| safe(n)).find(|n| list.iter().any(|l| l == n))).or_else(|| {
            let region = |s: &str| if s.contains("(USA") || s.contains("World") { 0.02 } else if s.contains("(Europe") { 0.01 } else { 0.0 };
            names_.iter().flat_map(|n| { let want = names::clean_title(n, false); list.iter().map(move |l| (names::similarity(&want, &names::clean_title(l, false)) + region(l), l)) })
                .filter(|x| x.0 >= 0.9).max_by(|a, b| a.0.total_cmp(&b.0)).map(|x| x.1.clone())
        });
        let Some(h) = hit else { return Ok(None) };
        Ok(Some(Details { provider: "libretro".into(), title: names::clean_title(&h, false), cover: vec![u("Named_Boxarts", &h)], shots: vec![u("Named_Snaps", &h), u("Named_Titles", &h)], ..Default::default() }))
    }

    // ---- SteamGridDB: alternative art ----
    pub async fn sgdb_art(&self, steam: Option<&str>, title: &str) -> Result<Vec<ArtOption>> {
        let Some(k) = &self.sgdb else { return Ok(vec![]) };
        let get = |p: String| self.json(self.http.get(format!("https://www.steamgriddb.com/api/v2/{p}")).bearer_auth(k));
        let mut id = None;
        if let Some(s) = steam { id = get(format!("games/steam/{}", enc(s))).await.ok().and_then(|v| v["data"]["id"].as_u64()); }
        if id.is_none() {
            let v = get(format!("search/autocomplete/{}", enc(title))).await?;
            id = v["data"].as_array().into_iter().flatten().filter(|g| names::similarity(title, g["name"].as_str().unwrap_or("")) >= 0.85).find_map(|g| g["id"].as_u64());
        }
        let Some(id) = id else { return Ok(vec![]) };
        let (a, b, c, d) = tokio::join!(get(format!("grids/game/{id}?dimensions=600x900")), get(format!("heroes/game/{id}")), get(format!("logos/game/{id}")), get(format!("grids/game/{id}?dimensions=460x215,920x430")));
        let mut out = vec![];
        for (kind, v) in [("cover", a), ("hero", b), ("logo", c), ("header", d)] {
            for x in v.unwrap_or(Value::Null)["data"].as_array().into_iter().flatten().filter(|x| x["nsfw"] != true && x["mime"] != "image/vnd.microsoft.icon").take(24) {
                out.push(ArtOption { kind, url: st(&x["url"]), thumb: st(&x["thumb"]), source: "SteamGridDB" });
            }
        }
        Ok(out)
    }

    /// Tries a key with one real request and reports what went wrong.
    pub async fn test(&self, provider: &str) -> Res<Value> {
        let r = match provider {
            "igdb" => self.igdb_search("Portal", "").await.map(|v| v.len()),
            "rawg" => self.rawg_search("Portal").await.map(|v| v.len()),
            "steamgriddb" => if self.sgdb.is_none() { Err(anyhow!("SteamGridDB has no key")) } else { self.sgdb_art(Some("620"), "Portal 2").await.map(|v| v.len()) },
            "steam" => self.steam_search("Portal").await.map(|v| v.len()),
            "gog" => self.gog_search("Witcher").await.map(|v| v.len()),
            p => return Err(crate::error::AppError::bad(format!("Unknown provider {p:?}."))),
        };
        Ok(match r { Ok(0) => json!({"ok": false, "message": "Answered, but found nothing."}), Ok(n) => json!({"ok": true, "message": format!("Working: {n} results.")}), Err(e) => json!({"ok": false, "message": e.to_string()}) })
    }
}

fn unix_date(v: &Value) -> String {
    v.as_i64().and_then(|t| time::OffsetDateTime::from_unix_timestamp(t).ok()).map(|d| d.date().to_string()).unwrap_or_default()
}

pub fn first_sentences(t: &str, max: usize) -> String {
    let t = t.lines().find(|l| !l.trim().is_empty() && !l.starts_with('#') && !l.starts_with('-')).unwrap_or("").trim();
    if t.chars().count() <= max { return t.to_string(); }
    let cut: String = t.chars().take(max).collect();
    match cut.rfind(". ") { Some(i) if i > 60 => cut[..=i].to_string(), _ => format!("{}…", cut.rsplit_once(' ').map_or(cut.as_str(), |x| x.0)) }
}
