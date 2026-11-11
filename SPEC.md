Git still shows server/.env.example as deleted, and that question is open. Should I commit these doc changes?# YoutubeBackup: specification

YoutubeBackup saves the songs you listen to on YouTube Music as tagged mp3 files in your music folder.
A Firefox extension reports what is playing to a small server on your computer; the server downloads the
audio with yt-dlp, names and tags it, and moves it to the music folder.

This file describes how the project works today. Everything here is implemented and tested. What is not
built yet is in [PLAN.md](PLAN.md).

---

## 1. Overview

```
Firefox (music.youtube.com)               Your computer
┌───────────────────────────┐   GET /?v=…   ┌──────────────────────────────────────────────────┐
│ extension                 │ ────────────► │ server (Node, 127.0.0.1:8080)                    │
│  content script: reads the│   (via the    │  metadata/<id>/  data.json, thumbnail            │
│  player bar every second  │   background  │   → queue → yt-dlp → parser → metadata providers │
│  background script: sends │   script)     │   → ffmpeg tags → move to the music folder       │
│  the request              │               │  musicIndex.json (what is in the music folder)   │
└───────────────────────────┘               └──────────────────────────────────────────────────┘
```

Parts of the repository:

| Path | What it is |
|---|---|
| `firefoxExtension/` | the Firefox extension (Manifest v2) |
| `server/` | the Node/TypeScript server, its scripts and its tests |
| `Makefile` | `make install`, `uninstall`, `restart`, `test`, `zip-extension` |
| `README.md` | how to install and use it |
| `SPEC.md` | this specification (how it works today) |
| `PLAN.md` | the future features (not built yet) |

Requirements: Node 22, `ffmpeg` and `ffprobe` (yt-dlp is downloaded by `make install`), systemd for the
background service, Firefox.

Goals of the design:
1. The file name is the clean title only, never the artist (the artist is added only on a name collision).
2. Tags are as complete as possible, from keyless external services.
3. The YouTube video id is kept inside the file, invisible, so a file can be traced back to its video.

## 2. Firefox extension (`firefoxExtension/`)

- `manifest.json`: Manifest v2, name `YoutubeDownloader`, gecko id `youtube-downloader@localhost`. The
  content script runs on `*://music.youtube.com/*`; a background script sends the requests. Permissions:
  `localhost:8080`, `127.0.0.1:8080`, `activeTab`, `webNavigation` and `ipinfo.io` (the current scripts do
  not use the last three).
- `YoutubeDownloader.js` (content script): every second it reads the `v` parameter of the page URL. When
  it changed (and is not empty), it reads the player bar:
  - the cover image, asking for a bigger square one (`=w60-h60` becomes `=w544-h544`);
  - the title;
  - the subtitle, parsed by `parseSubtitle`: songs look like `Artist • Album • 2006`, other videos like
    `Channel • 20M views • 245K likes`. The year is accepted only as 4 digits, and the album only when a
    year confirms that the subtitle is a song.
  It then sends `{ v, thumbnail, title, author, album, year }` to the background script. Errors are
  logged; the loop keeps running.
- `background.js`: turns the message into a `GET http://127.0.0.1:8080/?v=…&thumbnail=…&title=…&author=…&album=…&year=…`
  request (CORS mode) and returns the response text.
- The extension is zipped with `make zip-extension` (to `~/Downloads/firefoxExtension.zip`) and loaded as a
  temporary add-on (see the README).
- Known limitation: the player bar is read one second after the URL changes, so the subtitle (author,
  album, year) can still be the previous song's. The server therefore prefers yt-dlp's data (section 5).

## 3. Server: the HTTP endpoint (`server/src/main.ts`)

- Express, listening on `127.0.0.1` only (not reachable from the network), on `PORT` (default 8080).
- `GET /` accepts only CORS requests (`Sec-Fetch-Mode: cors`) from `https://music.youtube.com` or
  `moz-extension://…`; anything else gets `403 forbidden`. `x-powered-by` is disabled.
- A request without a valid video id (`^[A-Za-z0-9_-]{11}$`; the extension also sends `v=null` on non-video
  pages) is answered `ignored`. The last id is remembered, so repeated requests for the same song are
  ignored; a new id starts `downloadAndSaveMetadata` and the answer is `ok`.
- On start the server also retries the failed downloads (section 4).

### `downloadAndSaveMetadata` (`downloader.ts`)
1. Creates `metadata/<videoId>/` (a non-recursive `mkdir`: if it exists the song was already handled and
   nothing else happens, which also avoids a race).
2. Writes `data.json` with `thumbnail`, `title`, `author`, `album`, `year` as received (text fields capped at
   500 characters).
3. Downloads the cover to `thumbnail.jpg` (only from allowed hosts, section 8) and waits for it, so it can be
   embedded after the audio download.
4. Queues `download(v)` without awaiting it, so the HTTP request is not held up.

## 4. Download pipeline

### Queue (`queue.ts`)
Downloads, tagging and file moves run one at a time: each task starts after the previous one has settled,
and a failing task does not stop the ones queued after it. A task must not `await` a new `enqueue` call
(it would wait on itself).

### `download(videoId)` (`downloader.ts`)
1. Invalid id: returns false.
2. **Duplicate check:** if `musicIndex.json` already has this id (and its file exists in the music folder),
   returns true at once. No yt-dlp, no service calls, nothing changes.
3. **yt-dlp** (`ytdlp.ts`, the binary `server/bin/yt-dlp` if present, else `yt-dlp` from `PATH`):
   `-f ba/b -x --audio-format mp3 --write-info-json --write-thumbnail --convert-thumbnails jpg
   -o "%(id)s.%(ext)s" -P metadata/<id> -- https://www.youtube.com/watch?v=<id>`. It writes `<id>.mp3`,
   `<id>.info.json` and `<id>.jpg` (a YouTube thumbnail, so there is always a cover fallback, also for retried
   songs). The neutral name means only `moveMusics` decides the final name.
4. On a yt-dlp failure the id is appended to the retry list (below); otherwise the song is **tagged**
   (section 8) and then `moveMusics` runs (section 6).
5. Returns true if yt-dlp succeeded (also for songs already downloaded). A tagging failure does not put the
   id back in the list, because the download itself succeeded (section 9).

### Retry list (`backupList.ts`, `src/musicBackup.txt`)
- One valid video id per line; kept in `src/` so it survives rebuilds of `dist/`. Created empty if missing.
- `retryBackupList` downloads each id one by one with `download(v)` and rewrites the file with only the ids
  that still failed.
- **At every start** `main.ts` queues the whole list (`downloadBackupList`). So after `make restart`, every
  id in `musicBackup.txt` is downloaded again. Two consequences:
  - The retry calls `download(v)` directly, so a retried song has **no `data.json` and no extension
    thumbnail**: everything works from yt-dlp's info json alone, and the cover falls back to yt-dlp's thumbnail.
  - The whole list runs in one queue slot, so live requests from the extension wait behind it.
- `node dist/downloader.js` (run directly) moves finished songs and then retries the list.

## 5. Parsing (`trackInfo.ts`)

`parseTrack(data, info)` is pure (no I/O) and the single source of every cleaning rule. It is the **only
source of the title and the artists**, because they decide the file name and the collisions; providers
only fill the other fields.

### What the real data looks like (from the 35 saved samples)
1. **Two shapes of yt-dlp output.**
   - *Topic releases* (`track`, `artist`, `artists`, `album`, `release_year` filled): clean, structured.
   - *Plain music videos* (those fields are `null`): only `title` like
     `Bruno Mars - When I Was Your Man (Official Music Video)` plus `channel`/`uploader`. The artist
     must be parsed from the title prefix. Channels are unreliable (`EminemMusic`, `MILEY`,
     `SAM SMITH`, `MARISAMONTE`, `Danni Carlos - Topic`, and `DJ Cat` for a Bishop Briggs remix).
2. **The extension's `data.json` is often stale or noisy.**
   - For Topic releases it has the **wrong artist/album/year** in 5 samples (the player bar subtitle
     had not updated yet): `1QJI6sPAiOg` (info: Charles Aznavour, data: Edith Piaf), `Cj0hFXT1H6Q`,
     `fFGtYfnGveM`, `oHWW9ufiVCc`, `ZZNA6fGNaAk`. It also happens for a plain video: `fk4BbF7B29w` is
     Adele's but `data.json` says `P!nk`.
   - Non-song videos carry stats in `author`: `"Bruno Mars, 1.5B views, 8.2M likes"`.
   - 4 samples have an empty `data.json` (`h5jz8xdpR0M`, `lVTYBwK6bO4`, `msKtLAk53LM`, `OpQFFLBMEPI`),
     and `pFoja4b0ZFo` has no info json at all.
   - Some `data.json` titles still contain the artist (`Two Feet - Go Fuck Yourself (Official Video)`,
     `Bishop Briggs - Triumph (DJ Cat Bachata Remix)`) or video noise (`... (Official Video)`).
3. **yt-dlp quirks.** `artist` uses a fullwidth comma (`Roberta Campos， Nando Reis`), and `artists`
   can hold one entry with a comma inside (`["Roberta Campos, Nando Reis"]`).
4. **Upload dates are not release years** (`AzP-Dlek7ZQ`: a 2026 upload of a 2011 song), so the upload
   year is only the last resort.

### Rules
- **Topic release (`info.track` exists):** title = `track`, artists from `info.artists` / `info.artist`
  (split on `,` `，` `;`), album and year from yt-dlp only (the extension's album/year are ignored, since
  they can be stale). An `X - ` prefix is never stripped from `track` (it can be part of a real title).
- **Plain video:** artist = the `X - ` prefix of the video title (`Lady Gaga, Bradley Cooper - Shallow`
  gives two artists), else the extension's author with the stats removed, else the cleaned channel
  (`- Topic`, `VEVO`, `Official/Officiel` removed). Title = the extension's player-bar title when
  present, else the video title. The prefix is removed from the player-bar title when it names a
  known artist (this also catches the DJ Cat remix, because the video title's prefix is known).
- **Title cleaning:** cut a `" | event"` suffix (ASCII or fullwidth bar); drop bracket groups made only of
  video words (`Official`, `Music`, `Video`, `Audio`, `Lyrics`, `HD`, `4K`, `Remaster(ed)`, `Explicit`,
  `Clean`; `Director's Cut` is **not** in this list, it stays in the title); **keep `feat./ft./featuring X`
  in the title**, normalized to `(feat. X)` (so `Song ft. X` becomes `Song (feat. X)`), and also add X to
  the artists. A featured artist in the `X - ` prefix (`Eminem ft. Rihanna - The Monster`) goes to the
  artists only; the title is `The Monster`. Meaningful groups stay (`(Acoustic)`, `(Radio Mix)`,
  `(Director's Cut)`, `(DJ Cat Bachata Remix)`, `(from A Star Is Born)`, `(Thème du Parrain)`). If cleaning
  leaves nothing, the original text is kept.
- **Featured artists come from both titles:** the player-bar title can lack the `(feat. X)` that the video
  title has (`acvIVA9-FMQ`: player bar `Lucky`, video `Lucky (feat. Colbie Caillat)`), so X is taken from
  either one and the title gets the `(feat. X)` group.
- **Artists are not split on `&`** (it appears inside real names): `Eminem & Rihanna` from the extension
  stays one entry; the video title's `Eminem ft. Rihanna` gives two.
- **Year:** `info.release_year` (4 digits), else the year of `info.upload_date` as the last resort; the
  extension's year is never used.
- **Outputs:** `title`, `searchTitle` (the title without the `(feat. X)` group, sent to providers),
  `artists`, `artist` (all artists joined with `, `), `albumArtist` (the first artist), `album`, `year`,
  `versionTag` (a removed `Remastered YYYY`/`Explicit`/`Clean` group, used only for collision hints) and
  `kind` (`release` for a Topic release, `video` for a plain video).

### Expected results on the samples
The 35 song folders (each with the extension's `data.json` and yt-dlp's `*.info.json`) live in
`server/test/fixtures/` and are the mock data of the tests.

| Folder id | title | artists | album | year |
|---|---|---|---|---|
| `-YICuUtkjlg` | Wrecking Ball (Director's Cut) | Miley Cyrus | | 2013 |
| `1QJI6sPAiOg` | La bohème | Charles Aznavour | La bohème | 1965 |
| `2-MBfn8XjIU` | Like I'm Gonna Lose You (feat. John Legend) | Meghan Trainor, John Legend | | 2015 |
| `AGwBxj14XY4` | WILD | Bishop Briggs | | 2019 |
| `A_jV1KnpCic` | Na Sua Estante | Pitty | Anacrônico | 2005 |
| `AzP-Dlek7ZQ` | The One That Got Away (Radio Mix) | Katy Perry | | 2026 (wrong; a providers' year replaces it) |
| `Cj0hFXT1H6Q` | Rota: Parla piu piano (Thème du Parrain) | Roberto Alagna, Yvan Cassar, Paris Symphony Orchestra | Roberto Alagna - The Sicilian | 2008 |
| `ClU3fctbGls` | What About Us | P!NK | | 2017 |
| `EHkozMIXZ8w` | The Monster | Eminem, Rihanna | | 2013 |
| `HP8Dcp2Bt3w` | Vaitimbora (Acoustic) | Mari Froes | Vaitimbora | 2025 |
| `I29JUuotXG4` | Epitáfio | Titãs | A Melhor Banda De Todos Os Tempos Da Última Semana | 2001 |
| `J08WH4-4798` | De Janeiro A Janeiro | Roberta Campos, Nando Reis | Varrendo a Lua | 2009 |
| `N_p6WbnKhhY` | Triumph (DJ Cat Bachata Remix) | Bishop Briggs | | 2024 |
| `NaFd8ucHLuo` | abcdefu | GAYLE | | 2021 |
| `OpQFFLBMEPI` | Just Give Me a Reason (feat. Nate Ruess) | P!nk, Nate Ruess | | 2013 |
| `PSaZmmF19qE` | Reza | Rita Lee, Roberto De Carvalho | Reza | 2012 |
| `SZA0Hdua9Y0` | Vilarejo | Marisa Monte | Infinito Particular | 2020 |
| `VeXvp9X2Vms` | Coisas Que Eu Sei | Danni Carlos | Música Nova | 2007 |
| `ZZNA6fGNaAk` | My Way | Frank Sinatra | My Way | 1969 |
| `acvIVA9-FMQ` | Lucky (feat. Colbie Caillat) | Jason Mraz, Colbie Caillat | | 2009 |
| `bo_efYhYU2A` | Shallow (from A Star Is Born) | Lady Gaga, Bradley Cooper | | 2018 |
| `ekzHIouo8Q4` | When I Was Your Man | Bruno Mars | | 2013 |
| `fFGtYfnGveM` | Perfidia | Andrea Bocelli | Pasión | 2012 |
| `fk4BbF7B29w` | Send My Love (To Your New Lover) | Adele | | 2016 |
| `h5jz8xdpR0M` | River | Bishop Briggs | | 2016 |
| `hFYL73n7Ktg` | Ainda Gosto Dela | Skank | Estandarte | 2008 |
| `hPzHz2G0XSI` | La foule | Edith Piaf | 1959 | 2011 |
| `lVTYBwK6bO4` | Mais Ninguém | Banda do Mar | Banda do Mar | 2014 |
| `msKtLAk53LM` | La vie en rose | Andrea Bocelli, Edith Piaf | Pasión | 2012 |
| `nZIPnZY4Ofw` | Oitavo Andar | Clarice Falcão | Clarice Falcão | 2012 |
| `oHWW9ufiVCc` | Bella Ciao | Yves Montand | Yves Montand Gold | 1962 |
| `pB-5XG-DbAA` | Stay With Me | Sam Smith | | 2014 |
| `pFoja4b0ZFo` (no info json) | Go Fuck Yourself | Two Feet | | |
| `r6zIGXun57U` | Legends Never Die (feat. Against The Current) | League of Legends, Against The Current | | 2017 |
| `vk6014HuxcE` | Empire State Of Mind (feat. Alicia Keys) | JAŸ-Z, Alicia Keys | | 2021 |

(For plain videos the year in this table is the upload year, the last resort; a provider match replaces
it in the final tag. An empty year means the parser has none.)

## 6. File names and the music library (`naming.ts`, `musicLibrary.ts`, `musicIndex.ts`)

"Music name" means both the file name and the title tag. The title tag is the clean title from the parser.
The file name is that title, sanitized and shortened. Adding an artist to a file name only happens on a
collision and never changes the title tag.

### Music folder
`MUSIC_DIR` if set, else the XDG music folder (`xdg-user-dir MUSIC`, unless it is the home folder), else
`~/Music`. It is created if missing.

### File name rules (`fitName(title, artist?, hint?, counter?)`)
- Removes characters illegal in file names (`/ \ : * ? " < > |` and control characters), collapses spaces,
  strips leading dots and trailing spaces/dots. If nothing is left, the name is `Unknown title`. The video
  id is never used as a name.
- **Limit of 100 characters for the title part only.** A longer title is cut to 98 characters plus `..`.
  The suffixes added on a collision (` (<artist>)`, ` (<hint>)`, ` (2)`) are **not** counted, so the final
  name can be longer than 100 characters. The artist and the hint are each capped at 30 characters.
- Safety cap: the whole name must stay within 250 bytes in UTF-8 (a filesystem limit is 255 and non-Latin
  text takes up to 4 bytes per character). If it does not, the title is cut further (still ending with `..`).
- **Names are compared in lowercase** (after Unicode NFC normalization), so `Stay.mp3` and `stay.mp3`
  collide. **Video ids are compared exactly** (they are case sensitive). Only `.mp3` files count as taken
  names.
- Two long titles cut to the same 100 characters simply collide and go through the rules below.

### Where a song goes (`planMove`, called by `moveSong`)
The artist is added to a name **only when a collision is detected**. `planMove` is pure: it receives the
new song (`videoId`, `title`, first `artist`, `album`, `year`, `versionTag`), the index entries (whose file
exists) and the names in the music folder, and returns `skip-duplicate`, or `move` with the final name and,
if needed, one rename of an existing file.

1. **Same id already in the library:** `skip-duplicate`. The new mp3 (and its `.lrc`) is deleted from
   `metadata/<id>/`; nothing is overwritten.
2. **No file has this title** (`<title>.mp3` is free and no index entry with another id has this title):
   move as `<title>.mp3`.
3. **Another song has this title.**
   - If that song still has the plain name and its artist (from the index) is known and different: rename
     the **existing** file to `<title> (<its artist>).mp3` and save the **new** one as
     `<title> (<new artist>).mp3`.
   - If the plain name was already split earlier, the new song goes straight to
     `<title> (<new artist>).mp3` (the plain name is never reused).
   - If the artists are the same (or one is unknown), a **hint** is added after the artist:
     `<title> (<artist>) (<hint>).mp3`, or `<title> (<hint>).mp3` when the artist is unknown. The hint is
     the first of these that is known for both songs and different: the version marker (`versionTag`),
     the album, the release year. Both files get their own hint: the existing file is renamed too, unless it
     was already split (then it keeps its name). Version words that stay in the title (`(Live)`,
     `(Acoustic)`, `(Remix)`, `(Director's Cut)`) already make the titles different, so they need no hint.
   - If no hint tells the songs apart: the existing file keeps its name and the new one gets a counter,
     `<title> (<artist>) (2).mp3`, then `(3)`, and so on (`<title> (2).mp3` when the artist is unknown).
   - A file in the folder that is not in the index (put there by hand) counts as taken by name, but it has
     no known artist, so it is never renamed; the new song takes the artist suffix.
4. **Safety.** The rename of the existing file runs first and uses `link` + `unlink` (it fails if the target
   exists, unlike `rename`). The new file is copied with `COPYFILE_EXCL` (it fails if the target exists).
   If either step fails, nothing is overwritten and the new mp3 stays in `metadata/<id>/`, so the next
   `moveMusics` run retries it. The index is updated after each successful step, and the source file is
   removed after the index is written.
5. **The `.lrc` companion** (section 8) always travels with its mp3 and has the same base name: when an
   existing song is renamed, its `.lrc` is renamed in the same step, and the new song's `.lrc` is saved
   under the new name, with the same no-overwrite rules. If the `.lrc` step fails, the error is logged, the
   mp3 stays moved, and the `.lrc` stays in `metadata/<id>/`. A stray `.lrc` in the folder that has no mp3
   is never touched or overwritten.

Songs already in the music folder are never retagged or renamed by any other path.

### `moveMusics` / `moveSong`
Scans every `metadata/<id>/` folder. A folder is skipped if it has `tagError.txt` or no `resolved.json`
(the song is not finished). The title, artists, album, year and version tag come from `resolved.json`. Each
folder is moved on its own, so one failure does not stop the others. Errors are logged, never thrown.

### `musicIndex.json` (in `server/`, next to `metadata/`, not in the music folder)
An array of `{ videoId, fileName, title, artist, album?, year?, versionTag?, hasLrc? }`, one entry per song
moved to the library (`fileName` includes `.mp3`; `artist` is the first artist; `album`, `year` and
`versionTag` are only used to pick a collision hint; `hasLrc` says a `<same base name>.lrc` sits next to the
mp3).
- It is how `planMove` finds the same id, the same title and the artist of an existing file, so no tag
  reading is needed for collisions.
- Every read checks that the entry's file still exists in the music folder; entries whose file is gone (for
  example after the folder was emptied) are ignored and dropped on the next write.
- Written atomically (temp file, then rename), because `node dist/downloader.js` can run next to the server
  and the in-process queue does not protect against that.
- Ignored by git, like `server/metadata/`.

## 7. The YouTube id inside the file

Goal: any song file can be traced back to `https://music.youtube.com/watch?v=<id>`. The id is **not** in the
file name, only in the file's metadata.

- Two tags: a custom text frame `TXXX:YOUTUBE_ID=<videoId>` (ffmpeg `-metadata YOUTUBE_ID=<videoId>`) and the
  `comment` tag with the full URL.
- `getVideoId(file)` (in `audioTagger.ts`) runs `ffprobe -v error -show_entries format_tags -of json` and
  takes `YOUTUBE_ID`, then the `v=` of `comment`, validated as a video id. ffprobe really exposes the custom
  frame as `YOUTUBE_ID` (checked by a test).
- If the custom tag is missing, the comment URL still carries the id; `metadata/<id>/` keeps
  `<id>.info.json`.

## 8. Tagging and metadata providers

### Tagging (`audioTagger.ts`)
`tagMp3(folder, videoId, providers?)` tags `metadata/<id>/<id>.mp3` with ffmpeg (the audio is copied
untouched, ID3v2.3):
1. Parses the track (section 5) and builds the query for the providers (below).
2. Runs the resolver; the parser's own values are the fallback when no provider matched or none is enabled.
3. Picks the cover: the first provider cover that downloads, then the extension's `thumbnail.jpg`, then
   yt-dlp's `<id>.jpg`. The cover is cropped to a square and embedded.
4. Writes the tags: `title`, `artist` (all artists joined with `, `), `album`, `album_artist` (the
   provider's, else the first artist), `date` (year), `track` (`n/total`), `disc`, `genre`, `isrc`, `lyrics`
   (an ID3 `USLT` frame), `YOUTUBE_ID`, `comment` (the URL), the MusicBrainz recording and release ids as
   custom text frames, and the cover. No duration tag.
5. Checks the result with ffprobe (`YOUTUBE_ID` must equal the id), then replaces the mp3.
6. Writes the timed lyrics to `<id>.lrc` (below) and, **last**, `resolved.json`.

A failing provider, cover or `.lrc` never fails tagging. A tagging failure is described in section 9.

### Lyrics and the `.lrc` file
- **Plain lyrics** go into the `USLT` tag when found. **Timed lyrics** go to `metadata/<id>/<id>.lrc` (UTF-8,
  no BOM, exactly as the provider returned them), a companion of the mp3 that `moveMusics` moves next to the
  song with the same base name (`Stay.mp3` and `Stay.lrc`) and renames together with it.
- LRCLIB matches by artist, title, album and duration (it only accepts a duration close to the song's), and
  the duration sent is the file's own, so timed lyrics are only returned when they fit this cut. Instrumental
  songs and songs without timed lyrics get no `.lrc`; without plain lyrics there is no tag. No other
  validation of the lyrics text. A missing or failed `.lrc` never blocks moving the mp3.

### What gets sent to the providers (`TrackQuery`)
- `title` and `artist` (first artist): from the parser. The title is sent **without** its `(feat. X)` group;
  the title tag and file name keep it.
- `album`: only for Topic releases (yt-dlp's `album`); never the extension's subtitle (it can be stale).
- `durationSec`: **from the file itself** (`ffprobe -show_entries format=duration`), else yt-dlp's
  `duration`. Never taken from a provider.
- `kind`: `"release"` for a Topic release (the audio is the album track, the duration is trustworthy) or
  `"video"` for a plain music video (intros/outros make the duration unreliable).
- `baseline`: the parser's album and year, used only by `ytdlpInfo`. `year` itself is an output.

### Providers (phase 1: keyless; each is its own file in `server/src/metadataProviders/`)

| Order | File | Request | Gives |
|---|---|---|---|
| 1 | `musicbrainz.ts` | `GET https://musicbrainz.org/ws/2/recording?query=recording:"<title>" AND artist:"<artist>"[ AND release:"<album>"] AND status:official&limit=10&fmt=json` | album, albumArtist, first-release year, track/disc numbers, ISRC, genres, MusicBrainz ids, the Cover Art Archive URL `coverartarchive.org/release/<mbid>/front` (built, not fetched) |
| 2 | `itunes.ts` | `GET https://itunes.apple.com/search?term=<artist> <title>&media=music&entity=song&limit=5&country=<ITUNES_COUNTRY>` | album, year, track number and total, disc, genre, 600x600 artwork |
| 3 | `deezer.ts` | `GET https://api.deezer.com/search?q=<artist> <title>&limit=5`, then `GET /track/<id>` | album, track number, disc, release date, ISRC, cover |
| 4 | `lrclib.ts` | `GET https://lrclib.net/api/get?track_name=…&artist_name=…&album_name=…&duration=<sec>` | plain and timed lyrics (needs the album an earlier provider found) |
| 5 | `ytdlpInfo.ts` | no network | the parser's album and year (always last) |

Provider details learned from real responses:
- **MusicBrainz** needs a `User-Agent` with an app name and a contact from `MUSICBRAINZ_CONTACT`; without it
  the provider is unavailable (it is **off until that variable is set**). 1 request/second. Lucene special
  characters (`+ - && || ! ( ) { } [ ] ^ " ~ * ? : \ /`) are escaped in values. `status:official` and
  `limit=10` are there because the plain top 5 for `Stay With Me` were only live, DJ-mix, music-video and
  bootleg recordings. Candidates are skipped when the recording is a music video (`video: true`), or when its
  releases are all unofficial or of the secondary type Live, DJ-mix, Remix or Demo (unless the title asks
  for that version). The release picked is the requested album, then a plain Album/Single/EP, then the
  earliest.
- **Deezer**: the advanced `artist:"..." track:"..."` syntax returned nothing in real requests, so the query
  is plain text. If `/track/<id>` fails, the search data is still used.
- Each provider retries once with the title without bracket groups (`Triumph (DJ Cat Bachata Remix)` becomes
  `Triumph`), but the version check still uses the full title.
- Every service-specific shape stays inside its provider; responses are untrusted: strings are trimmed and
  capped (500 characters; lyrics 100,000) before they reach ffmpeg.

### How a candidate is judged (`similarity.ts`, shared by the providers)
1. Normalize both strings: Unicode NFD without accents, lowercase, `&` to `and`, `feat./ft.` parts (also a
   bracketed group) removed, punctuation removed, spaces collapsed.
2. **String score** = the higher of Jaro-Winkler similarity and a token-set ratio (shared words divided by the
   words of the shorter string). Jaro-Winkler handles typos and `P!nk`/`Pink`; the token score handles
   reordered words and extra words. When the shorter string has a single word, the shared words are divided
   by the longer string's word count, so `Stay` does not equal `Stay With Me` by token score.
3. **Title score** against the candidate title; **artist score** = the best score between the query artist
   and the candidate's artists (no query artist means no match). If the query and the candidate have an
   album, the album score is a small bonus.
4. **Version words** (`live`, `remix`, `acoustic`, `instrumental`, `karaoke`, `cover`, `demo`, `radio edit`,
   `re-record`): if one side has such a word and the other does not, the candidate is rejected. The words
   are also searched in the candidate's disambiguation (MusicBrainz) and album title, so a recording marked
   `live, 2024` or an album `Live at Abbey Road` is rejected. This keeps "Triumph (DJ Cat Bachata Remix)"
   from matching the album version and the reverse.
5. **Duration**: for `kind: "release"` a difference above 5 seconds rejects the candidate; for
   `kind: "video"` a difference above 30 seconds only lowers the confidence by 0.1 (music videos have
   different cuts, e.g. the 414 s Katy Perry upload).
6. **Confidence** = `0.6 * title + 0.4 * artist` (plus the album bonus of up to 0.05, capped at 1), accepted
   when the title score is at least 0.85, the artist score at least 0.7, and the confidence at least
   `METADATA_MIN_CONFIDENCE` (default 0.85). Below that: `no-match`. A wrong match is worse than none.

### The contract (`metadataProviders/types.ts`) and the resolver
Every provider default-exports an object implementing one interface, so adding, swapping or removing a
provider never touches the resolver or the tagger. `index.ts` is the only place that knows which providers
exist; `METADATA_PROVIDERS` (comma separated, in chain order) selects them without code changes.

```ts
/** What we know about the song before asking any provider. */
export interface TrackQuery {
	videoId: string
	title: string              // parseTrack's searchTitle: cleaned, without the "(feat. X)" group
	artist?: string            // first artist
	album?: string             // Topic releases only
	durationSec?: number       // from the mp3 file, else from YouTube; never from a provider
	kind: "release" | "video"  // Topic release or plain music video
	known?: Partial<TrackMetadata>     // what earlier providers already filled in
	baseline?: Partial<TrackMetadata>  // what the parser/yt-dlp already knows (album, year); only ytdlpInfo uses it
}

/** Every field is optional; a provider returns only what it actually found. */
export interface TrackMetadata {
	album: string
	albumArtist: string
	year: string               // 4 digits, from the release date
	trackNumber: number
	trackTotal: number
	discNumber: number
	genres: string[]
	isrc: string
	lyrics: string             // plain text, goes in the tag
	syncedLyrics: string       // LRC format ("[mm:ss.xx] line"), goes in the .lrc file
	coverUrl: string
	durationSec: number        // only used to judge the candidate; never written to the file
	ids: Record<string, string>  // e.g. { musicbrainzRecording: "...", musicbrainzRelease: "...", deezer: "..." }
}

export type ProviderResult =
	| { status: "match"; confidence: number; metadata: Partial<TrackMetadata> }  // confidence 0..1
	| { status: "no-match" }
	| { status: "error"; reason: string }    // timeout, 429, 5xx, bad JSON, network

export interface MetadataProvider {
	/** Stable id used in env config and in resolved.json, e.g. "musicbrainz". */
	readonly name: string
	/** True if it needs an API key/token; such providers are phase 2. */
	readonly requiresKey: boolean
	/** Fields it can supply, so the resolver can skip it when they are all filled already. */
	readonly provides: ReadonlyArray<keyof TrackMetadata>
	/** False when its key/contact is missing; the resolver then skips it without an error. */
	isAvailable(): boolean
	/** Never throws: every failure is returned as { status: "error" }. Must honor `signal`. */
	lookup(query: TrackQuery, signal: AbortSignal): Promise<ProviderResult>
}
```

`TrackMetadata` has no `title` or `artists`: the parser stays their only source.

**How the resolver (`metadataResolver.ts`) runs the chain:** it walks the providers in order. A provider is
called only if it is available and at least one field in its `provides` is still missing from the wanted
fields (`album`, `albumArtist`, `year`, `trackNumber`, `trackTotal`, `discNumber`, `genres`, `isrc`,
`lyrics`, `syncedLyrics`, `coverUrl`). Each call gets `AbortSignal.timeout(METADATA_TIMEOUT_MS)` (default
10 s) and the whole song has a budget of 30 s, so the download queue is never blocked for long. Matches
below the confidence threshold are ignored; errors are logged and skipped. The first match fills what it
has; later providers only fill the gaps (a provider's `durationSec` is never used; `ids` are merged). The
resolver also keeps the cover URL of **every** matched provider, in chain order, so a failed cover download
can try the next one. It never imports a specific provider and never throws.

### Year
The year tag is the **release year from a provider's release date**, not YouTube's data (MusicBrainz's first
release date is preferred: the original release, not a later compilation). If no provider matched: yt-dlp's
`release_year` (Topic releases), and as the **last resort** the year of the video's upload date (which can
be wrong, e.g. a recent re-upload of an old song). The extension's `year` is never used.

### Covers (`coverDownload.ts`, `validation.ts`)
- Only https URLs on allowed hosts are fetched: `*.googleusercontent.com`, `*.ytimg.com`, `*.ggpht.com`
  (Google/YouTube), `coverartarchive.org`, `*.archive.org` (the Cover Art Archive redirects there),
  `*.mzstatic.com` (iTunes), `*.dzcdn.net` (Deezer). The host is checked again on the final URL after
  redirects; the response must be an image of at most 10 MB; 15 s timeout.
- The Cover Art Archive URL is built without a request, so it can 404: a failed download moves on to the next
  provider's cover, then to the extension's thumbnail, then to yt-dlp's.

### `resolved.json`
`metadata/<id>/resolved.json` records the final values (`title`, `artists`, `artist`, `albumArtist`,
`album`, `year`, `versionTag`, `trackNumber`, `trackTotal`, `discNumber`, `genres`, `isrc`, `ids`,
`hasLyrics`, `hasLrc`) and which provider supplied each field (`sources`), an audit trail. It is written
last, so it also marks the song as finished: `moveMusics` only moves folders that have it, and reads the
title, artists, album, year and version tag from it. Nothing reads it to retag.

## 9. Failures and duplicates

### Tagging failures (`tagError.txt`)
- Tagging counts as failed if ffmpeg exits with an error, the mp3 is missing, **or** the check with ffprobe
  after tagging does not show `YOUTUBE_ID` equal to the id.
- On failure: the error is logged, `metadata/<id>/tagError.txt` (error text and time) is written, and the mp3
  **and its `.lrc`** are **not** moved. They stay in `metadata/<id>/` to be handled later. The original mp3 is
  left untouched.
- `moveMusics` skips any folder that contains `tagError.txt` or has no `resolved.json`. Deleting
  `tagError.txt` (after fixing the cause) lets the next move run (the next download, or
  `node dist/downloader.js`) move the file.
- The download itself succeeded, so the id is not put back in `musicBackup.txt`.

### Other fallbacks
1. **A provider is down or rate limited** (429/5xx/timeout): the resolver skips to the next one and logs it.
2. **No provider matches or the network is down:** the song is tagged with the parser's values (title,
   artists, and yt-dlp's album and `release_year`, else the upload year) and moved on. There is no later
   re-resolve and no retagging.
3. **Wrong match risk:** the similarity rules above; below the threshold there is no match.

### Duplicates (no extra calls, no overwrites)
`download()` returns at once for an id already in the index (section 4); `planMove` repeats the check as a
safety net, and its `COPYFILE_EXCL` guarantees an existing file is never replaced.

## 10. Configuration

`server/src/paths.ts` loads `server/.env` at startup with `process.loadEnvFile` (a missing file is fine, real
environment variables win, `.env` is ignored by git). It works with the existing systemd unit, so no
reinstall is needed. `server/.env.example` lists every variable (all commented out, with their defaults).

| Variable | Default | Used for |
|---|---|---|
| `PORT` | `8080` | server port |
| `MUSIC_DIR` | XDG music folder, then `~/Music` | where finished songs go |
| `METADATA_PROVIDERS` | `musicbrainz,itunes,deezer,lrclib,ytdlpInfo` | providers and their order |
| `METADATA_MIN_CONFIDENCE` | `0.85` | minimum match confidence |
| `METADATA_TIMEOUT_MS` | `10000` | per-provider request timeout |
| `MUSICBRAINZ_CONTACT` | (none) | contact in the MusicBrainz `User-Agent`; required for that provider, never hardcoded |
| `ITUNES_COUNTRY` | `US` | iTunes store country |
| `LASTFM_API_KEY`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `DISCOGS_TOKEN`, `ACOUSTID_API_KEY` | (none) | reserved for the future providers (nothing reads them yet) |

## 11. Installation and operation

- `make install` (`server/scripts/install.sh`): warns if `ffmpeg` is missing, downloads the latest yt-dlp to
  `server/bin/`, runs `npm install` and `npm run build`, writes the systemd **user** unit
  `~/.config/systemd/user/youtube-backup.service` (working directory `server/`, `node dist/main.js`,
  `Restart=always`, `RestartSec=5`), enables and starts it, and enables lingering so it runs at boot.
- `make restart` (`restart.sh`): rebuilds and restarts the service, then reports whether it is active (and
  where the logs are if not).
- `make uninstall` (`uninstall.sh`): stops and removes the service and `server/bin/`. Music, metadata and
  project files are kept; lingering is left enabled.
- `make test`: builds the server and runs its tests. `make zip-extension`: zips the extension to
  `~/Downloads`. `make help` lists them.
- Logs: `journalctl --user -u youtube-backup`.
- The README explains all of this for users.

## 12. Tests (`make test`)

Runner: Node's built-in `node:test` (no extra dependency); `server/package.json` `test` is
`tsc && node --test "dist/**/*.test.js"`. No test uses the network.

| File | Covers |
|---|---|
| `trackInfo.test.ts` | unit tests of the parser helpers; the sample table above; invariants over every fixture; the stale-subtitle cases |
| `naming.test.ts` | `fitName` and every `planMove` rule |
| `musicLibrary.test.ts` | `moveSong` on temp folders: move, collisions with the `.lrc`, duplicates, `tagError.txt`, stray `.lrc`, hand-placed files, deleted files in the index |
| `audioTagger.test.ts` | the **ffprobe check**: generates a 1-second mp3, tags it, reads it back (`YOUTUBE_ID`, `comment`, title, artist, album, date, track, disc, genre, `USLT` lyrics, cover stream), the `.lrc`, `resolved.json`, corrupted files and `tagError.txt`. Skipped with a message when `ffmpeg`/`ffprobe` are missing |
| `similarity.test.ts` | matches and rejections (remix vs original, `P!nk`/`Pink`, reordered words, release vs video durations) |
| `metadataProviders/providers.test.ts` | each provider alone, against responses recorded from the real services |
| `metadataResolver.test.ts` | the chain order, gaps, skips, errors, thresholds, timeouts and budget, the registry |
| `validation.test.ts` | the cover host allowlist and video ids |

Test data: `server/test/fixtures/` (the 35 saved songs, read-only; the live `metadata/` folder starts empty
and `paths.ts` recreates it) and `server/test/responses/` (real service responses; the LRCLIB lyrics were
replaced by placeholder text and the Deezer track response was trimmed). `testSupport.ts` has the helpers.

## 13. Design decisions and known limitations

Decisions:
- The music folder is not migrated, retagged or re-resolved later; a rename only happens on a collision.
- Providers: keyless first (phase 1); keyed ones only after (see PLAN.md).
- Collisions: artist added only when needed, to both files; the same artist gets a hint (version marker, then
  album, then year) on both files, and a counter only if no hint differs; names compared in lowercase, ids
  exactly; the title part capped at 100 characters with `..` (suffixes not counted, 250-byte cap on the whole).
- Titles keep `(feat. X)` (normalized) while the artists tag also lists X; providers are searched without it.
- `Director's Cut` stays in the title. The `X - ` prefix is always removed from plain video titles.
- Duration comes from the file, else YouTube; never from a provider. Strict duration check only for Topic
  releases (a 0.1 confidence penalty for a plain video more than 30 s off).
- The parser is the only source of title and artists; providers never change them.
- Plain lyrics in the `USLT` tag, timed lyrics in a `.lrc` with the same base name as the mp3.
- Tag failures are logged, leave the mp3 in `metadata/<id>/` with `tagError.txt`, and are handled by hand.
- Covers: provider covers first, Google/YouTube only as a fallback.
- The index lives in the server folder, not in the music folder.

Known limitations:
- MusicBrainz's data for the sample song `Stay With Me` has no 2014 studio recording, so its best accepted
  match is a 2024 re-release, and its year wins over iTunes's correct 2014 whenever it matches. MusicBrainz
  is off until `MUSICBRAINZ_CONTACT` is set.
- Jaro-Winkler can still score a one-word title about 0.87 against a longer title that starts with it
  (`Stay` / `Stay With Me`) when the artist is the same.
- A retried song has no extension data (`data.json`), so it relies on yt-dlp's info json alone.
- A song whose tagging failed is not retried automatically (section 9).

