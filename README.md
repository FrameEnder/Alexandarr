# Alexandarr

A game archive you host yourself. Upload the games you own (Steam, GOG or your own ROM dumps) and each one becomes a store-style page, with box art, description, tags and screenshots found for you. Everyone you give an account can browse, download and edit.

- **Server:** one small Docker container for Intel, AMD and ARM, including UGREEN NAS models.
- **Apps:** Linux AppImage, Windows installer, Android APK. They update themselves from this repository, or from any other you choose.
- **Web page:** the same store in a browser, with uploads and ZIP downloads.

## Start the server

On a UGREEN NAS, open the **Docker** app, go to **Project**, create a project and paste [`docker-compose.yml`](docker-compose.yml). Anywhere else:

```sh
curl -LO https://raw.githubusercontent.com/FrameEnder/Alexandarr/main/docker-compose.yml
docker compose up -d        # or: podman compose up -d
docker logs alexandarr      # shows the setup code and the certificate fingerprint
```

1. Set `ALEXANDARR_HOSTS` in the file to your server's names and addresses before the first start.
2. Open `https://<your server>:7667`. The browser warns once, because the server made its own certificate.
3. Enter the setup code from the log and create the admin account.
4. Add people under **Admin, Accounts**. Each gets a password and an API key.

To update the server, pull the new image: `docker compose pull && docker compose up -d`.

## Get the apps

They are on the [latest release](https://github.com/FrameEnder/Alexandarr/releases/latest).

| System | File |
| --- | --- |
| Linux | `Alexandarr.AppImage` (mark it as executable) |
| Windows | `Alexandarr-Setup.exe` (not code signed, so SmartScreen asks: More info, Run anyway) |
| Android 8 or later | `Alexandarr.apk` |

Enter the server's address, compare the fingerprint with the one in the log, and sign in with an API key or your password.

### Updates from another repository

In the app, open **Account and settings, Updates** and enter any GitHub, Gitea or Forgejo repository that publishes releases with the same file names. A fork of this repository does that by itself on every push to `main`.

## Who can do what

| | User | Moderator | Admin |
| --- | --- | --- | --- |
| Browse, download, upload | yes | yes | yes |
| Edit listings, artwork and tags, and undo changes | yes* | yes* | yes |
| Flag an upload | | yes | yes |
| Act on flags, hide or delete games | | | yes |
| Accounts, settings, activity log | | | yes |

\* An admin can limit editing to the uploader and admins.

## How games are recognized

In this order:

1. The Steam app ID or GOG ID inside the files.
2. For ROMs, the file's hash, looked up on Hasheous.
3. The cleaned-up name, compared with Steam, GOG, IGDB, RAWG and Wikipedia. Only a close match is used; anything less is listed under **Needs a match**, where **Identify** lets you pick.

Box art for ROMs comes from libretro. Steam, GOG, Hasheous, libretro and Wikipedia need no key. Add free **IGDB** and **SteamGridDB** keys under **Admin, Settings** for full console details and many more covers. Fields that someone has edited are never overwritten by a later lookup.

### Uploading many at once

- **Choose files** takes any number. Each ROM, installer or disc image becomes its own game.
- **Choose a folder of ROMs** goes through a folder and its subfolders, and leaves out saves, pictures and notes.
- **Choose a game folder** is for one game made of many files, such as an installed PC game.

Discs of one game, a `.cue` or `.gdi` with its tracks, parts of one archive, GOG's `.bin` parts, and a Switch game with its updates are kept together as one game. You see the list before anything is sent, and files the archive already has start unticked. ISO, BIN, CHD and similar images don't say which console they are for, so name their folder after it (`PS2`, `Sony - PlayStation 2`) or choose the platform for the batch.

## Your library, recommendations and shelves

The **Library** is laid out like Steam's: your games down the left, grouped into Favorites, your collections and Uncategorized, with a search box and a filter (your games, everything in the archive, on this device, downloaded, favorites, played, not interested). Choose a game for its banner, download button and details; Home shows your recent games and a shelf for each collection. In the apps, **Delete from this device** (on the game, in the Library, or under Transfers) removes a downloaded game's files and keeps it on the server.

Every game page has **Add to favorites**, **Mark as played**, **Add to a collection** and **Not interested**. Your **Library** gathers them, along with everything you've downloaded and the collections you make. Collections are yours alone.

**Recommended for you** on the front page works much like a store's. It looks at what each game is (its tags, with rarer ones counting more, genres, developer, publisher, platform, decade and features) and at what you did: downloads, favorites, played games, collections and listings you keep coming back to, with older activity fading. It also looks at what other people on the server have in common with you. Ratings and new arrivals give a small lift, and the picks are spread out so one tag or developer doesn't fill the row. Each pick says why it was chosen. **Not interested** keeps a game out. **Your discovery queue** (under New and popular) shows a dozen picks one at a time, skipping games you looked at in the last month.

Moderators and admins curate **shelves**: rows on everyone's front page. A shelf is either picked by hand (use **Add to a shelf** on a game's page) or filled from a search and kept up to date (use **Save as a shelf** on any search). Arrange them under **Shelves**, linked from the front page.

### Trailers

Trailers are found with the rest of a game's details: from Steam for PC games, and from IGDB (as YouTube videos) when an admin has added an IGDB key. Listings that were already matched get their trailers looked up in the background after the update. Steam trailers play right in the listing, streamed through the server, so the apps never contact Steam themselves. YouTube trailers open on YouTube. Editors can add a YouTube trailer, remove trailers or change their order under **Edit listing, Trailers**.

## Verified dumps and RetroAchievements

Cartridge and disc games are checked against the **No-Intro** and **Redump** lists, which name every known good dump by its checksums. The server reads each game's files once in the background (inside ZIP files too, and without the headers some NES, SNES and Lynx files carry), fetches the lists for the systems in your archive from the libretro database, and marks each version **Verified**, **Partly verified** or **Not in the lists** (often a hack, translation or bad dump). CHD, RVZ and other packed formats can't be checked. Admins see the totals, the games that didn't match, and can add official .dat files from DAT-o-MATIC or redump.org under **Admin, Verified dumps**.

With a RetroAchievements web API key under **Admin, Settings**, games show their achievements. Each person adds their RetroAchievements username under **Account** to see what they've earned. Games are found by the checksum RetroAchievements uses for cartridges, or else by title, and the page says which, because achievements only unlock with the exact copy RetroAchievements supports.

### Folders by platform

In the apps, **Account, This device, Folders by platform** sorts downloads into a folder per platform: ES-DE, EmuDeck and RetroDECK names (gba, snes, psx), Batocera, Knulli and ROCKNIX names, full platform names, or your own. A game that is a single file goes straight into its platform folder, as front ends expect, so pointing ES-DE at the download folder is all it takes.

### Where downloads go

Many front ends and emulators don't look inside folders, so with **ROMs go straight into their platform folder** on (the ES-DE and Batocera choices turn it on), a console game's files go loose into its platform folder:

- A single ROM, or an archive, goes in as it is. If its name is taken, it gets a " (2)".
- A disc game's `.cue` and tracks, or the discs and `.m3u` of a multi-disc game, go in side by side. They refer to each other by name, so if any name is already taken there, that copy keeps a folder of its own instead of being renamed.
- Readme, `.nfo` and checksum files are left out, since they would only clutter the folder and clash between games.
- PC games (Windows, DOS, Linux, ScummVM and the like) always keep a folder of their own. So does anything whose files show it is a program or a folder dump: a `.exe` or `.sh`, a PS3 `PS3_GAME` folder, a Wii U `code`/`content`/`meta` folder, or two files with the same name. A game with no platform folder to go into keeps its folder too.

The apps notice games deleted or moved by hand, for example in a file manager or a front end. They check when they start, every few minutes, when you come back to the window, and when you open the library or a game. A game whose files are all gone drops off "On this device". One missing only some of its files, like a `.cue` without a track, says so on its page. Games on a drive that's unplugged or not mounted, or an SD card that's out, are left as they are until the drive is back.

Delete knows which is which: a loose game deletes exactly its own files and never the platform folder or the games beside it, and a game with a folder deletes that folder. Games found by **Games already here** work the same way: a disc game found loose in `roms/psx` is remembered file by file.

### Install folders by platform

Under **Account → This device → Install folders by platform** you can give any platform a folder of its own anywhere on the device, such as another drive or an SD card. Games for that platform download straight into it instead of the download folder.

The app also looks at the download folder for platform folders that are already there, such as `roms/gba`, `Nintendo - GameCube`, `Sony - PlayStation 2 (Redump)`, or a folder full of `.nsp` files. It makes them those platforms' install folders. Folder names from ES-DE, Batocera, No-Intro and Redump, and emulator names, are recognised, along with file extensions that belong to one platform. Only names are read, so this is quick. It runs when the app starts and whenever the download folder changes, and only fills in platforms you haven't set. If you change the download folder, the folders it set up from the old one are replaced. **Look for platform folders in the download folder** runs it again by hand.

### Games already here

**Account → This device → Games already here** looks through a folder, or on the desktop app through the whole computer (home folder, other drives and mounted disks), for copies of the server's games. They're found by checksum, whatever they're called: single files, whole game folders, and ROMs that the server keeps inside an archive. Only files the same size as one on the server get read, and only past the first 8 MB when that part matches, so even a big drive goes quickly. Pick which ones to mark as installed. A game found in more than one place is listed with each place, and its library page shows them all. Each can be deleted, or forgotten while leaving the files alone. You can also have the app look in your chosen folders and install folders each time it starts.

### Settings on the lower screen (AYN Thor and other dual-screen devices)

The lower screen has its own library too: your games, what's on the device, favorites, played, downloaded, each collection, everything, and not interested, as chips above the covers, sorted by recent or A to Z. A tick marks games on the device. Opening a game shows the same things as the full library: verified-dump badge, where it is on the device (with delete and forget), favorite, played and collections, achievements and cloud saves.

Start, or tapping Settings, opens every setting on the lower screen, in sections: Screens, This device, Cloud saves, Account, and Server for admins. LB and RB switch sections; for admins, LT and RT move between the server pages.

## Cloud saves

The desktop and Android apps keep game saves on the server and bring them back on your other devices. Set it up under **Account → Cloud saves** on each device:

- **Folders with a save for each game**: RetroArch's saves folder (also what ES-DE, EmuDeck and Batocera use), its states folder, or any folder where saves are named after the game file. A save is matched to a game you downloaded by that game's file name, so `Pocket Comet (Europe).srm` belongs to `Pocket Comet (Europe).gba`. The desktop app suggests the usual places, Flatpak ones included; Android asks you to pick the folder once.
- **Whole folders**: for emulators that keep saves their own way (PCSX2, DuckStation, Dolphin, PPSSPP, RPCS3 and others). Each folder is one named set, and devices using the same name share it.
- **PC games through Ludusavi** (desktop): Ludusavi knows where thousands of PC games keep saves, including Steam games on Bazzite and SteamOS. Install it from Flathub or its website.

The apps sync when they start, every 10 minutes and when they come back to the front, or when you press Sync now. If two devices both changed a save since they last synced, the game's library page asks which to keep. The copy that isn't chosen is still kept on the server. The last 10 saves of each set are kept and any of them can be brought back. On the web page you can add save files to a game, and download any save as a ZIP. Saves go up to 128 MB per set and are stored in the data volume under `saves/`.

### Uploads are never added twice

Finishing an upload is safe to repeat. If an app misses the server's answer while a big game is being put in place (a dropped connection, the app closed or crashed), it asks again and gets the same game back instead of uploading everything a second time. The server also checks every finished upload against the archive: files that are already there byte for byte, under any name, point at the game that has them rather than making a copy.

If duplicates were made before this (by v0.1.39 or earlier), **Admin → Overview** lists them. **Remove all copies** keeps the earliest of each, with its artwork, and moves favorites, played marks, collections, shelves and cloud saves from the copies to it.

Copies with the same file names and sizes but different contents (two different dumps, or a copy damaged on its way) are listed apart. Each shows how many 8 MB pieces differ from the first and whether it matches No-Intro or Redump. They're never removed automatically: you pick the one to keep, and a verified dump is picked for you when there is one.

### Version-to-version savings

When you upload a new version of a game that's already in the archive, the app first sends a checksum of each 8 MB piece. Pieces the earlier versions already hold are copied on the server instead of sent again, so a patch only uploads what changed. On Btrfs (UGREEN NAS volumes) and XFS the copy shares the same blocks on disk, so the unchanged parts take no extra space. Each version shows how much it shares, and the admin overview shows the total.

## Security and transfers

- HTTPS from the first start. The apps remember the server's certificate and refuse any other.
- Passwords are stored with Argon2id, and API keys only as hashes. Each key can be revoked on its own.
- Files travel in 8 MB pieces, each with a SHA-256. Small files are packed together, several connections run at once, every piece is checked on arrival, and both directions resume after a dropped connection or a restart.
- Games are stored as ordinary files in the library folder, so you can always get at them without Alexandarr.

Back up the `data` and `library` folders together.

## Settings for the container

| Variable | Default | Meaning |
| --- | --- | --- |
| `ALEXANDARR_PORT` | `7667` | Port to listen on |
| `ALEXANDARR_HOSTS` | | Names and addresses for the certificate it makes |
| `ALEXANDARR_CERT`, `ALEXANDARR_KEY` | | Paths to your own certificate and key |
| `ALEXANDARR_TLS` | `on` | `off` only behind a reverse proxy that adds HTTPS |
| `ALEXANDARR_SECURE_COOKIE` | `off` | `on` behind such a proxy |
| `ALEXANDARR_ADMIN_USER`, `ALEXANDARR_ADMIN_PASSWORD` | | Create the first admin without the setup code |
| `ALEXANDARR_IGDB_CLIENT_ID`, `ALEXANDARR_IGDB_CLIENT_SECRET`, `ALEXANDARR_STEAMGRIDDB_KEY`, `ALEXANDARR_RAWG_KEY` | | Database keys, if you prefer not to use the page |
| `ALEXANDARR_LOG` | `info` | `debug` for more detail |

Forgotten admin password: `docker exec alexandarr alexandarr reset-password <username> <new password>`

## API

The full reference is in the app under your name, **API reference**, and as OpenAPI at `/api/v1/openapi.json`. Send a key as `Authorization: Bearer alx_…`.

```sh
curl -k -H "Authorization: Bearer $KEY" "https://nas.local:7667/api/v1/games?tags=Roguelike&sort=rating"
curl -k -H "Authorization: Bearer $KEY" -OJ "https://nas.local:7667/api/v1/versions/1/archive.zip"
```

## Build and release

Every push is built and tested by [GitHub Actions](.github/workflows/build.yml). A push to `main` also publishes a release with all three apps and the image.

**Do this once, before you install the Android app:** run `bash scripts/android-signing.sh`. Android accepts an update only if it has the same signature as the installed app, so the repository needs a key of its own. Back up the `android-signing` folder it makes.

| Folder | What | Work on it |
| --- | --- | --- |
| `server` | Rust server | `cargo test`, `cargo run` |
| `ui` | Interface shared by the web page and all apps | `ALEXANDARR=https://nas.local:7667 npm run dev` |
| `desktop` | Electron app | copy `ui/dist` to `desktop/ui`, then `npm test`, `npm start` |
| `android` | Kotlin app | build `ui` first, then `./gradlew assembleDebug` |

Build `ui` before `server`, which carries it inside its own file.

## Controllers and two screens

Every app and the web page work with a controller. Under your name, **Account and settings, Controller**, choose when: when a controller is used (the default), always, or never. The D-pad or left stick moves, A selects, B goes back, X downloads, Y searches, LB and RB switch sections, Start opens the menu, and the right stick scrolls. The desktop app has a full-screen switch, also on F11.

On a phone or handheld with a second screen, such as the AYN Thor, the Android app can use both: the selected game's art, screenshots and description above, and a store you browse with the controller or by touch below. Turn it on with **Use both screens** in the same place, and **Swap the screens** if they come out the wrong way round. On the lower screen, one tap or the D-pad chooses a game and shows it above, a second tap or A opens it, LT and RT make the covers smaller or bigger, and Start opens settings. The Android app fills the whole screen; turn that off with **Full screen** in the same place. In a browser, opening the page with `?screen=top` in one window and `?screen=bottom` in another does the same.
