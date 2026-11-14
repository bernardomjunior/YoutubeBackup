# YoutubeBackup: specification

YoutubeBackup saves the songs you listen to on YouTube Music as tagged mp3 files in your music folder.
A Firefox extension reports what is playing to a small server on your computer; the server downloads the
audio (with yt-dlp today), names and tags it, and moves it to the music folder.

This file describes how the project works today. Everything here is implemented and tested.

---

## 1. Overview

```
Firefox (music.youtube.com)               Your computer
┌───────────────────────────┐   GET /?v=…   ┌──────────────────────────────────────────────────┐
│ extension                 │ ────────────► │ server (Node, 127.0.0.1:8080)                    │
│  content script: reads the│   (via the    │  HTTP endpoint → work/requests/<id>.json         │
│  player bar every second  │   background  │  download stage → work/downloaded/<id>/          │
│  background script: sends │   script)     │  gather stage   → work/gathered/<id>/            │
│  the request              │               │  tag stage      → music folder, work/done/<id>/  │
│                           │               │  musicIndex.json (what is in the music folder)   │
└───────────────────────────┘               └──────────────────────────────────────────────────┘
```

The server is four independent parts. They never call each other: each one only reads the folder the
previous one filled and fills the next (section 4). Any of them can be replaced without touching the others.

Parts of the repository:

| Path | What it is |
|---|---|
| `firefoxExtension/` | the Firefox extension (Manifest v2) |
| `server/` | the Node/TypeScript server, its scripts and its tests |
| `Makefile` | `make install`, `uninstall`, `restart`, `token`, `zip-extension`, `logs`, `logs-all`, `test` (section 11) |
| `README.md` | how to install and use it |
| `SPEC.md` | this specification (how it works today) |

Requirements: Node 22, `ffmpeg` and `ffprobe` (on `PATH` or in `server/bin/`), Firefox, and for the background
service either Linux with systemd, `curl` (to download yt-dlp in `make install`) and `zip` (for
`make zip-extension`), or Windows 10/11 with Windows PowerShell 5.1 (section 11).

External tools: `toolPath(name)` in `core/paths.ts` uses `server/bin/<name>` (`<name>.exe` on Windows) when it
exists, else the bare name found on `PATH`. It resolves `yt-dlp`, `ffmpeg` and `ffprobe`; when `ffmpeg` is local,
yt-dlp gets its folder with `--ffmpeg-location`.

Goals of the design:
1. The file name is the clean title only, never the artist (the artist is added only on a name collision).
2. Tags are as complete as possible, from keyless external services.
3. The YouTube video id is kept inside the file, invisible, so a file can be traced back to its video.

## 2. Firefox extension (`firefoxExtension/`)

- `manifest.json`: Manifest v2, name `YoutubeDownloader`, gecko id `youtube-downloader@localhost`. The
  content script runs on `*://music.youtube.com/*`; the background scripts are `token.js`, then
  `background.js`, which sends the requests. Permissions:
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
- `token.js`: `const EXTENSION_TOKEN = "…"`, written by `make token` and ignored by git (section 3). Without
  it the extension still loads and sends its requests without a token.
- `background.js`: turns the message into a `GET http://127.0.0.1:8080/?v=…&thumbnail=…&title=…&author=…&album=…&year=…`
  request (CORS mode) with the token in an `X-Extension-Token` header, and returns the response text.
- The extension is zipped with `make zip-extension` (to `~/Downloads/firefoxExtension.zip`) and loaded as a
  temporary add-on (see the README).
- Known limitation: the player bar is read one second after the URL changes, so the subtitle (author,
  album, year) can still be the previous song's. The server therefore prefers yt-dlp's data (section 5).

## 3. Server: the HTTP endpoint (`server/src/http/server.ts`)

- Express, listening on `127.0.0.1` only (not reachable from the network), on `PORT` (default 8080).
- **Who may call it.** `GET /` accepts only CORS requests (`Sec-Fetch-Mode: cors`) whose `Origin` is
  `https://music.youtube.com` or a Firefox extension (`moz-extension://<uuid>`; with `EXTENSION_ORIGIN` set,
  only that one). A web page cannot forge these headers, so other sites are refused. `x-powered-by` is
  disabled.
- **The token.** Any installed extension passes the origin check, so when `EXTENSION_TOKEN` is set every
  request must also carry it in an `X-Extension-Token` header (compared in constant time). `make token`
  creates it in `server/.env` and copies it to the extension's `token.js` (section 11). Without the variable
  the check is off and a line at startup says so.
- **The preflight.** Because of the custom header the browser first sends `OPTIONS /`. For an allowed origin
  it is answered `204` with `Access-Control-Allow-Headers: X-Extension-Token` (cached 10 minutes); otherwise
  `403`. A preflight carries no token and never records anything.
- A refused request gets `403 forbidden` and a log line (`rejected request: …` or `rejected preflight: …`).
- A request without a valid video id (`^[A-Za-z0-9_-]{11}$`; the extension also sends `v=null` on non-video
  pages) is answered `ignored`. The last id is remembered, so the same song repeated while it plays is only
  answered `ok`; a new id is recorded, answered `ok`, and logged as `<id> "<title>" by <author>: requested`
  (or `already requested` when its request file was still waiting).
- **Recording a song is all the endpoint does.** It writes `work/requests/<videoId>.json` with `videoId`,
  `title`, `author`, `album`, `year` (each capped at 500 characters) and `thumbnail` (2000) as received. It
  downloads nothing and calls no other part: the download stage finds the file on its next tick.
- The file appears complete or not at all (written under a hidden name, then hard-linked), and an existing
  request is never replaced.

## 4. The pipeline: three stages that share only folders

```
work/
  requests/<id>.json    written by the HTTP endpoint
  downloading/<id>/     the download stage's scratch folder (emptied at every start)
  downloaded/<id>/      extension.json, audio.mp3, ytdlp.json, ytdlp.info.json, source-thumbnail.jpg?
  gathered/<id>/        the same, plus metadata/<provider>.json, tags.json, cover.jpg?, lyrics.lrc?
  done/<id>/            what is left after the mp3 went to the music folder (the audit trail)
```

Each JSON file of raw data in a song's folder is named after **where its data came from**; `tags.json` holds
the values merged from them:

| File | Written by | Holds |
|---|---|---|
| `extension.json` | download stage | what the extension saw (a copy of the request) |
| `<provider>.json` (`ytdlp.json`) | download stage | the download provider's name and the neutral fields it reported |
| `ytdlp.info.json` | yt-dlp | yt-dlp's full info json, kept as it is |
| `metadata/<provider>.json` (`metadata/itunes.json`…) | gather stage | what one metadata provider answered: `provider`, `accepted` (whether it was used), `status` (`match`, `no-match`, `error`) and its `confidence` and `metadata`, or the `reason` of an error. One file per provider asked; a provider skipped (unavailable, or nothing left for it to fill) has none |
| `tags.json` | gather stage | the final values the tag stage writes, merged from the parser and the providers (section 8) |

`server/work/` is ignored by git (`WORK_DIR` moves it). A stage takes songs from one folder and delivers them
to the next with **one rename**, which is atomic: a song is always in exactly one folder, and a stage removes
its input only after its output is complete. A crash at any moment therefore loses nothing: at the next
start every stage simply finds its songs where they were.

The stages do not import each other. What they have in common is the file names and the shape of
`tags.json`, both in `pipeline/jobFiles.ts`. The gather stage finds the download provider's file as the
one `<name>.json` that is neither `extension.json` nor `tags.json`, so it needs no list of download
providers (a download provider may therefore not be called `extension` or `tags`). The metadata providers'
files are in their own folder so they are never mistaken for it. `main.ts` is the only file that knows all of them: it creates
the folders, starts the HTTP endpoint and starts one runner per stage.

### Source layout (`server/src/`)
Files are grouped by what they do; each stage has its own folder with everything only it uses.

| Folder | Holds |
|---|---|
| `main.ts` | the composition (the only file that imports every part) |
| `core/` | `config.ts` (numbers from the environment), `paths.ts` (server root, `.env`, yt-dlp/ffmpeg/ffprobe, index file), `jsonFile.ts`, `validation.ts` (video ids, cover hosts) |
| `http/` | `server.ts`, the endpoint (section 3) |
| `pipeline/` | what the stages share: `jobFiles.ts`, `stageRunner.ts`, `workDirs.ts`, and `migrate.ts` (old data) |
| `download/` | stage 1: `downloadStage.ts` and `providers/` (`types.ts`, `index.ts`, `ytdlp.ts`) |
| `gather/` | stage 2: `gatherStage.ts`, `trackInfo.ts` (parsing), `similarity.ts`, `metadataResolver.ts`, `coverDownload.ts`, and `providers/` (one file per metadata service, plus `http.ts`) |
| `tag/` | stage 3: `tagStage.ts` and `audioTagger.ts` (ffmpeg/ffprobe) |
| `library/` | the music folder: `naming.ts`, `musicLibrary.ts`, `musicIndex.ts` |

The tests live in `server/test/` in the same folders (section 12).

### The stage runner (`pipeline/stageRunner.ts`)
The only code the stages share. Every `tickMs` it lists the stage's input folder and handles **one song at
most**, the oldest one that is allowed to run. The next tick starts `tickMs` after the previous one finished,
so `tickMs` is also the shortest time between two songs. A stage answers `done`, `retry` (it may work later)
or `giveUp` (it never will); a stage that throws counts as `retry`.

**Retries are limited.** A failed song stays in its folder and waits `tickMs` × 2, then × 4, × 8… before
the next attempt, while other songs keep going. After `maxAttempts` failures (or one `giveUp`) the song is
**parked**: this process never tries it again. The attempt count is kept in memory on purpose, so
**restarting the server is what lets a parked song be tried again**. The last error is written next to the
song as `<id>.error.txt` (time, stage, attempt, reason) and removed when the song succeeds.

### Stage 1: download (`download/downloadStage.ts`), `requests/` → `downloaded/`
1. **Duplicate check:** a song already in `musicIndex.json` (with its file still in the music folder), or
   already in `downloaded/` or `gathered/`, is dropped: the request is deleted, nothing is downloaded.
2. Asks the **download providers** (below) in order, each in a fresh `downloading/<id>/` folder.
3. Accepts an answer **only if** the audio file exists, is not empty and ffprobe reads a duration from it.
4. Renames the files to `audio.mp3` and `source-thumbnail.jpg`, writes `<provider>.json` (the provider's
   name and what the source says about the song) and `extension.json` (a copy of the request), renames the folder to
   `downloaded/<id>/`, and **only then deletes the request**.
5. If no provider delivered, the request stays: `retry`, or `giveUp` when every provider said the video is
   gone for good. One download may take `DOWNLOAD_TIMEOUT_MS` at most.

### Download providers (`download/providers/`)
The stage knows no download tool, only this contract (`types.ts`):

```ts
export interface SourceInfo {     // every field optional; the names parseTrack reads
	title?: string; channel?: string; uploader?: string; artist?: string; artists?: string[]
	album?: string; track?: string; release_year?: number; upload_date?: string; duration?: number
}

export type DownloadResult =
	| { status: "ok"; audioFile: string; source: SourceInfo; thumbnailFile?: string }
	| { status: "unavailable"; reason: string }   // removed or private: never tried again
	| { status: "error"; reason: string }         // may work later: one attempt

export interface DownloadProvider {
	readonly name: string
	isAvailable(): boolean
	/** Fills `destDir` freely. Never throws. Must stop when `signal` aborts. */
	download(videoId: string, destDir: string, signal: AbortSignal): Promise<DownloadResult>
}
```

`index.ts` is the only place that knows which providers exist; `DOWNLOAD_PROVIDERS` (comma separated, in the
order they are tried) selects them. Replacing yt-dlp, or adding a second tool as a fallback, is one new file
plus one entry there.

**`ytdlp.ts`** (the binary `server/bin/yt-dlp` if present, else `yt-dlp` from `PATH`) runs
`-f ba/b -x --audio-format mp3 --write-info-json --write-thumbnail --convert-thumbnails jpg --retries 0
--extractor-retries 0 -o "%(id)s.%(ext)s" -P <destDir> -- https://www.youtube.com/watch?v=<id>`. It returns
`<id>.mp3`, `<id>.jpg` (a YouTube thumbnail, so there is always a cover fallback) and the neutral fields
picked out of the info json, which it renames to `ytdlp.info.json` and leaves in the folder. yt-dlp's own retries are off: the
stage decides when to try again. Its `ERROR:` lines are the failure reason; a private or removed video is
`unavailable`.

### Stage 2: gather (`gather/gatherStage.ts`), `downloaded/` → `gathered/`
It only reads what stage 1 left and collects everything that can be known about the song (section 8): it
parses the track, asks the metadata providers (each answer goes to `metadata/<provider>.json`), downloads
the cover, writes `lyrics.lrc` and, **last**, `tags.json`. It never changes the audio and never runs ffmpeg. A failing provider, cover or lyrics file does
not fail the song.

### Stage 3: tag (`tag/tagStage.ts`), `gathered/` → the music folder and `done/`
It writes the values of `tags.json` into the audio with ffmpeg (`audio.mp3` becomes `tagged.mp3`), moves
the result to the music folder under its final name (section 6) and renames the folder to `done/<id>/`. It
asks no outside server. Each step can be repeated, so a song interrupted half way continues where it stopped.

### Rate limits: nothing outside is asked faster than configured
- **Per stage:** one song per tick. `DOWNLOAD_TICK_MS` is the shortest time between two downloads, and
  `GATHER_TICK_MS` between two songs' metadata lookups.
- **Per service:** inside a song, every request to an outside server first waits on that service's throttle
  (`serviceThrottle` in `gather/providers/http.ts`): `MUSICBRAINZ_INTERVAL_MS`, `ITUNES_INTERVAL_MS`,
  `DEEZER_INTERVAL_MS`, `LRCLIB_INTERVAL_MS`, and `COVER_INTERVAL_MS` for cover downloads.
- **No hidden retries:** a failed request is not repeated inside a song. It is one failed attempt of the
  stage (download) or a skipped provider (gather), and the limits above apply to the next attempt.

### Data from before the stages (`pipeline/migrate.ts`)
At start, once: each old `metadata/<id>/` folder moves to `done/<id>/` (or, if it still holds an untagged
mp3, to `downloaded/<id>/` in the new shape), and each id in the old retry list `src/musicBackup.txt` becomes
a request; the list is then removed. Nothing is overwritten, and it is skipped when `WORK_DIR` is set.

At every start, song folders in `downloaded/`, `gathered/` and `done/` that still have the earlier names get
the new ones (`renameOldJobFiles`): `request.json` → `extension.json`, `source.json` → `<provider>.json`
(from its `provider` field), `track.json` (or `providers.json`) → `tags.json`, `<id>.info.json` →
`ytdlp.info.json`. A file
whose new name already exists is left alone.

## 5. Parsing (`gather/trackInfo.ts`)

`parseTrack(data, info)` is pure (no I/O) and the single source of every cleaning rule. It is the **only
source of the title and the artists**, because they decide the file name and the collisions; providers
only fill the other fields. The gather stage calls it with `extension.json` (what the extension saw) as `data`
and `ytdlp.json` (what the download provider reported) as `info`. Below, "the extension's `data.json`" and
"yt-dlp's info json" are those two files: the names are the ones of the saved samples, which were recorded
before the stages existed and have the same fields.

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

## 6. File names and the music library (`library/`: `naming.ts`, `musicLibrary.ts`, `musicIndex.ts`)

"Music name" means both the file name and the title tag. The title tag is the clean title from the parser.
The file name is that title, sanitized and shortened. Adding an artist to a file name only happens on a
collision and never changes the title tag.

### Music folder
`MUSIC_DIR` if set, else the XDG music folder (`xdg-user-dir MUSIC`, unless it is the home folder), else
`~/Music` (on Windows, where `xdg-user-dir` does not exist, `%USERPROFILE%\Music`; set `MUSIC_DIR` if the
Music folder was moved, for example to OneDrive). It is created if missing.

### File name rules (`fitName(title, artist?, hint?, counter?)`)
- Removes characters illegal in file names (`/ \ : * ? " < > |` and control characters), collapses spaces,
  strips leading dots and trailing spaces/dots. If nothing is left, the name is `Unknown title`. The video
  id is never used as a name.
- A name that is a Windows device name (`CON`, `PRN`, `AUX`, `NUL`, `COM0`–`COM9`, `LPT0`–`LPT9`, any case),
  alone or before a dot, gets `_` after that word (`Con` → `Con_.mp3`, `Aux.Live` → `Aux_.Live.mp3`), on every
  system, so the music folder can be copied to Windows.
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

1. **Same id already in the library:** `skip-duplicate`. The new mp3 (and its `.lrc`) is deleted from the
   song's folder; nothing is overwritten.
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
   If either step fails, nothing is overwritten and the new mp3 stays in `gathered/<id>/`, so the tag
   stage's next attempt retries it. The index is updated after each successful step, and the source file is
   removed after the index is written.
5. **The `.lrc` companion** (section 8) always travels with its mp3 and has the same base name: when an
   existing song is renamed, its `.lrc` is renamed in the same step, and the new song's `.lrc` is saved
   under the new name, with the same no-overwrite rules. If the `.lrc` step fails, the error is logged, the
   mp3 stays moved, and the `.lrc` stays in the song's folder (it ends up in `done/<id>/lyrics.lrc`). A stray
   `.lrc` in the music folder that has no mp3 is never touched or overwritten.

Songs already in the music folder are never retagged or renamed by any other path.

### `moveSong(folder, musicDir, indexPath)`
Called by the tag stage for one song folder. It needs `tagged.mp3` and `tags.json` (title, artists, album,
year and version tag come from it) and takes `lyrics.lrc` along when present. It returns true when the mp3
has left the folder (moved, or discarded as a duplicate) and false when it is still there, in which case the
tag stage reports a failed attempt. Errors are logged, never thrown.

### `musicIndex.json` (in `server/`, next to `work/`, not in the music folder)
An array of `{ videoId, fileName, title, artist, album?, year?, versionTag?, hasLrc? }`, one entry per song
moved to the library (`fileName` includes `.mp3`; `artist` is the first artist; `album`, `year` and
`versionTag` are only used to pick a collision hint; `hasLrc` says a `<same base name>.lrc` sits next to the
mp3).
- It is how `planMove` finds the same id, the same title and the artist of an existing file, so no tag
  reading is needed for collisions.
- Every read checks that the entry's file still exists in the music folder; entries whose file is gone (for
  example after the folder was emptied) are ignored and dropped on the next write.
- Only the tag stage writes it, one song at a time; the download stage only reads it. It is written
  atomically (temp file, then rename), so a reader never sees half a file.
- Ignored by git, like `server/work/`. `INDEX_FILE` moves it.

## 7. The YouTube id inside the file

Goal: any song file can be traced back to `https://music.youtube.com/watch?v=<id>`. The id is **not** in the
file name, only in the file's metadata.

- Two tags: a custom text frame `TXXX:YOUTUBE_ID=<videoId>` (ffmpeg `-metadata YOUTUBE_ID=<videoId>`) and the
  `comment` tag with the full URL.
- `getVideoId(file)` (in `tag/audioTagger.ts`) runs `ffprobe -v error -show_entries format_tags -of json` and
  takes `YOUTUBE_ID`, then the `v=` of `comment`, validated as a video id. ffprobe really exposes the custom
  frame as `YOUTUBE_ID` (checked by a test).
- If the custom tag is missing, the comment URL still carries the id; `work/done/<id>/` keeps
  `tags.json`, `metadata/`, `extension.json`, `ytdlp.json` and `ytdlp.info.json`.

## 8. Tagging and metadata providers

This work is split between two stages (section 4): **gather** decides every value and writes it to
`tags.json`; **tag** writes those values into the file. The tag stage looks nothing up, and the gather stage
never touches the audio.

### Gathering (`gather/gatherStage.ts`)
1. Parses the track (section 5) and builds the query for the providers (below).
2. Runs the resolver; the parser's own values are the fallback when no provider matched or none is enabled.
   Each provider's answer is written to `metadata/<provider>.json` (the folder is emptied first, so a second
   run does not keep the first run's answers).
3. Picks the cover: the first one that downloads, trying the provider covers in chain order and then the
   extension's thumbnail (saved as `cover.jpg`); if none does, the download provider's
   `source-thumbnail.jpg`.
4. Writes the timed lyrics to `lyrics.lrc` (below) and, **last**, `tags.json`.

### Tagging (`tag/tagStage.ts`, `tag/audioTagger.ts`)
`writeTaggedCopy(input, output, track, cover?)` tags with ffmpeg (the audio is copied untouched, ID3v2.3):
1. Writes the tags: `title`, `artist` (all artists joined with `, `), `album`, `album_artist` (the
   provider's, else the first artist), `date` (year), `track` (`n/total`), `disc`, `genre`, `isrc`, `lyrics`
   (an ID3 `USLT` frame), `YOUTUBE_ID`, `comment` (the URL), the MusicBrainz recording and release ids as
   custom text frames, and the cover, cropped to a square. No duration tag.
2. Checks the result with ffprobe (`YOUTUBE_ID` must equal the id). Only then does the stage keep the result
   as `tagged.mp3` and delete `audio.mp3`; on any failure the output is removed and `audio.mp3` is untouched.

A tagging failure is described in section 9.

### Lyrics and the `.lrc` file
- **Plain lyrics** go into the `USLT` tag when found. **Timed lyrics** go to `lyrics.lrc` in the song's folder
  (UTF-8, no BOM, exactly as the provider returned them), a companion of the mp3 that `moveSong` moves next to
  the song with the same base name (`Stay.mp3` and `Stay.lrc`) and renames together with it.
- LRCLIB matches by artist, title, album and duration (it only accepts a duration close to the song's), and
  the duration sent is the file's own, so timed lyrics are only returned when they fit this cut. Instrumental
  songs and songs without timed lyrics get no `.lrc`; without plain lyrics there is no tag. No other
  validation of the lyrics text. A missing or failed `.lrc` never blocks moving the mp3.

### What gets sent to the providers (`TrackQuery`)
- `title` and `artist` (first artist): from the parser. The title is sent **without** its `(feat. X)` group;
  the title tag and file name keep it.
- `album`: only for Topic releases (yt-dlp's `album`); never the extension's subtitle (it can be stale).
- `durationSec`: **from the file itself** (`ffprobe -show_entries format=duration`), else the `duration` in
  `ytdlp.json`. Never taken from a metadata provider.
- `kind`: `"release"` for a Topic release (the audio is the album track, the duration is trustworthy) or
  `"video"` for a plain music video (intros/outros make the duration unreliable).
- `baseline`: the parser's album and year, used only by `ytdlpInfo`. `year` itself is an output.

### Providers (all keyless; each is its own file in `server/src/gather/providers/`)

| Order | File | Request | Gives |
|---|---|---|---|
| 1 | `musicbrainz.ts` | `GET https://musicbrainz.org/ws/2/recording?query=recording:"<title>" AND artist:"<artist>"[ AND release:"<album>"] AND status:official&limit=10&fmt=json` | album, albumArtist, first-release year, track/disc numbers, ISRC, genres, MusicBrainz ids, the Cover Art Archive URL `coverartarchive.org/release/<mbid>/front` (built, not fetched) |
| 2 | `itunes.ts` | `GET https://itunes.apple.com/search?term=<artist> <title>&media=music&entity=song&limit=5&country=<ITUNES_COUNTRY>` | album, year, track number and total, disc, genre, 600x600 artwork |
| 3 | `deezer.ts` | `GET https://api.deezer.com/search?q=<artist> <title>&limit=5`, then `GET /track/<id>` | album, track number, disc, release date, ISRC, cover |
| 4 | `lrclib.ts` | `GET https://lrclib.net/api/get?track_name=…&artist_name=…&album_name=…&duration=<sec>` | plain and timed lyrics (needs the album an earlier provider found) |
| 5 | `ytdlpInfo.ts` | no network | the parser's album and year (always last) |

Provider details learned from real responses:
- **MusicBrainz** needs a `User-Agent` with an app name and a contact from `MUSICBRAINZ_CONTACT`; without it
  the provider is unavailable (it is **off until that variable is set**). 1 request/second
  (`MUSICBRAINZ_INTERVAL_MS`; every other service has its own interval too, section 10). Lucene special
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

### How a candidate is judged (`gather/similarity.ts`, shared by the providers)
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

### The contract (`gather/providers/types.ts`) and the resolver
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
	/** Stable id used in env config, in tags.json and as its file name in metadata/, e.g. "musicbrainz". */
	readonly name: string
	/** Fields it can supply, so the resolver can skip it when they are all filled already. */
	readonly provides: ReadonlyArray<keyof TrackMetadata>
	/** False when its key/contact is missing; the resolver then skips it without an error. */
	isAvailable(): boolean
	/** Never throws: every failure is returned as { status: "error" }. Must honor `signal`. */
	lookup(query: TrackQuery, signal: AbortSignal): Promise<ProviderResult>
}
```

`TrackMetadata` has no `title` or `artists`: the parser stays their only source.

**How the resolver (`gather/metadataResolver.ts`) runs the chain:** it walks the providers in order. A provider is
called only if it is available and at least one field in its `provides` is still missing from the wanted
fields (`album`, `albumArtist`, `year`, `trackNumber`, `trackTotal`, `discNumber`, `genres`, `isrc`,
`lyrics`, `syncedLyrics`, `coverUrl`). Each call gets `AbortSignal.timeout(METADATA_TIMEOUT_MS)` (default
10 s) and the whole song has a budget of 30 s, so the gather stage is never blocked for long. Matches
below the confidence threshold are ignored; errors are logged and skipped. The first match fills what it
has; later providers only fill the gaps (a provider's `durationSec` is never used; `ids` are merged). The
resolver also keeps the cover URL of **every** matched provider, in chain order, so a failed cover download
can try the next one. It never imports a specific provider and never throws.

### Year
The year tag is the **release year from a provider's release date**, not YouTube's data (MusicBrainz's first
release date is preferred: the original release, not a later compilation). If no provider matched: yt-dlp's
`release_year` (Topic releases), and as the **last resort** the year of the video's upload date (which can
be wrong, e.g. a recent re-upload of an old song). The extension's `year` is never used.

### Covers (`gather/coverDownload.ts`, `core/validation.ts`)
- Only https URLs on allowed hosts are fetched: `*.googleusercontent.com`, `*.ytimg.com`, `*.ggpht.com`
  (Google/YouTube), `coverartarchive.org`, `*.archive.org` (the Cover Art Archive redirects there),
  `*.mzstatic.com` (iTunes), `*.dzcdn.net` (Deezer). Redirects are followed by hand: every hop is checked
  against these hosts **before** it is requested, at most 5 hops. The response must be an image of at most
  10 MB; 15 s timeout.
- The Cover Art Archive URL is built without a request, so it can 404: a failed download moves on to the next
  provider's cover, then to the extension's thumbnail, then to the download provider's.
- Cover downloads are spaced by `COVER_INTERVAL_MS`, whatever the host.

### `tags.json` (`pipeline/jobFiles.ts`)
Written last by the gather stage, so it also marks the folder as complete. It holds the final values:
`videoId`, `title`, `artists`, `artist`, `albumArtist`, `album`, `year`, `versionTag`, `trackNumber`,
`trackTotal`, `discNumber`, `genres`, `isrc`, `ids`, `lyrics` (the plain text), `hasLrc`, `cover` (the cover's
file name in the folder) and which provider supplied each field (`sources`). It is the **only input of the
tag stage** besides the audio and the cover, and it is read back strictly (wrong types are dropped; without
`videoId` and `title` the song cannot be tagged), so it can be corrected by hand while a song waits in
`gathered/`. Afterwards it stays in `done/<id>/` as the audit trail; nothing reads it to retag.

## 9. Failures and duplicates

Every stage fails the same way (section 4): the song **stays in its folder**, the error is logged and written
to `<id>.error.txt` beside it, the stage tries again a limited number of times with a growing wait, and then
leaves the song alone until the server restarts.

| Stage | A failure is | The song waits in |
|---|---|---|
| download | no provider delivered a readable audio file | `work/requests/<id>.json` |
| gather | the folder has no `audio.mp3`, or a file could not be written | `work/downloaded/<id>/` |
| tag | ffmpeg failed, the ffprobe check did not show `YOUTUBE_ID` equal to the id, `tags.json` is unusable, or the move to the music folder failed | `work/gathered/<id>/` |

To try a parked song again, fix the cause and run `make restart`. To drop it, delete its request file or
folder. A song that fails in the tag stage is not downloaded again: its audio is still in `gathered/<id>/`.

### Other fallbacks
1. **A metadata provider is down or rate limited** (429/5xx/timeout): the resolver skips to the next one and
   logs it. It does not count as a failed attempt of the song.
2. **No provider matches or the network is down:** the song is tagged with the parser's values (title,
   artists, and the source's album and `release_year`, else the upload year) and moved on. There is no later
   re-resolve and no retagging.
3. **Wrong match risk:** the similarity rules above; below the threshold there is no match.

### Duplicates (no extra calls, no overwrites)
The download stage drops a request for an id already in the index (section 4); `planMove` repeats the check
as a safety net, and its `COPYFILE_EXCL` guarantees an existing file is never replaced. A song deleted from
the music folder is no longer in the index, so it is downloaded again the next time it plays.

## 10. Configuration

`server/src/core/paths.ts` loads `server/.env` at startup with `process.loadEnvFile` (a missing file is fine, real
environment variables win, `.env` is ignored by git). It works with the existing systemd unit or scheduled
task, so no reinstall is needed. `server/.env.example` lists every variable the server reads, set to its default (an empty value means
the default, which then depends on the machine).

| Variable | Default | Used for |
|---|---|---|
| `PORT` | `8080` | server port |
| `EXTENSION_TOKEN` | (none; `make token` sets it) | secret the extension must send in `X-Extension-Token` (section 3) |
| `EXTENSION_ORIGIN` | (none) | optional: the only extension origin accepted, `moz-extension://<uuid>` (changes on reinstall) |
| `MUSIC_DIR` | XDG music folder, then `~/Music` (`%USERPROFILE%\Music` on Windows) | where finished songs go |
| `DOWNLOAD_PROVIDERS` | `ytdlp` | download tools, in the order they are tried |
| `DOWNLOAD_TICK_MS` | `5000` | shortest time between two downloads |
| `DOWNLOAD_MAX_ATTEMPTS` | `3` | download attempts per song before it waits for a restart |
| `DOWNLOAD_TIMEOUT_MS` | `600000` | longest time one download may take |
| `GATHER_TICK_MS` | `2000` | shortest time between two songs' metadata lookups |
| `GATHER_MAX_ATTEMPTS` | `3` | gather attempts per song before it waits for a restart |
| `TAG_TICK_MS` | `1000` | how often the tag stage looks for a song (local work only) |
| `TAG_MAX_ATTEMPTS` | `3` | tag attempts per song before it waits for a restart |
| `MUSICBRAINZ_INTERVAL_MS` | `1000` | shortest time between two requests to MusicBrainz |
| `ITUNES_INTERVAL_MS` | `3000` | the same for iTunes (its limit is about 20 requests a minute) |
| `DEEZER_INTERVAL_MS` | `500` | the same for Deezer |
| `LRCLIB_INTERVAL_MS` | `1000` | the same for LRCLIB |
| `COVER_INTERVAL_MS` | `1000` | shortest time between two cover downloads |
| `METADATA_PROVIDERS` | `musicbrainz,itunes,deezer,lrclib,ytdlpInfo` | providers and their order |
| `METADATA_MIN_CONFIDENCE` | `0.85` | minimum match confidence |
| `METADATA_TIMEOUT_MS` | `10000` | per-provider request timeout |
| `MUSICBRAINZ_CONTACT` | (none) | contact in the MusicBrainz `User-Agent`; required for that provider, never hardcoded |
| `ITUNES_COUNTRY` | `US` | iTunes store country |
| `WORK_DIR`, `INDEX_FILE` | `server/work`, `server/musicIndex.json` | move the work folders and the index, to try a second server next to the running one (with its own `PORT` and `MUSIC_DIR`) |

The numbers are read once at start (`core/config.ts`). A value that is not a whole number, or is too small (a tick
below 100 ms, fewer than 1 attempt), is logged and replaced by the default. Changing a variable needs
`make restart`.

## 11. Installation and operation

The `make` targets pick the scripts of the system: the bash scripts below on Linux, the PowerShell scripts
of the Windows list further down when `OS` is `Windows_NT`. `npm start` (`server/scripts/start.mjs`) runs the
restart script of the system.

On Linux (`server/scripts/linux/*.sh`):

- `make install` (`server/scripts/linux/install.sh`): first runs `make token` and `make zip-extension` (below), then
  warns if `ffmpeg` or `ffprobe` is missing (in `server/bin/` and on `PATH`), downloads the latest yt-dlp to
  `server/bin/`, runs `npm install` and `npm run build`, writes the systemd **user** unit
  `~/.config/systemd/user/youtube-backup.service` (working directory `server/`, `node dist/main.js`,
  `Restart=always`, `RestartSec=5`), enables and starts it, and enables lingering so it runs at boot.
- `make restart` (`restart.sh`): makes sure the token exists and rezips the extension (below), rebuilds and
  restarts the service, then reports whether it is active (and where the logs are if not).
- `make uninstall` (`uninstall.sh`): stops and removes the service and `server/bin/yt-dlp`. Music, the work
  folders, an ffmpeg put in `server/bin/` and project files are kept; lingering is left enabled.
- `make token` (`token.sh`): creates the extension token in `server/.env` and `firefoxExtension/token.js`
  (both ignored by git), or reuses the existing one; `token.sh --new` replaces it (the extension must then be
  reloaded). `make zip-extension`: runs `make token`, then zips the
  extension to `~/Downloads`. `make install` and `make restart` run both first, so the zip always matches
  the server's token.
- `make test`: builds the server and runs its tests. `make help` lists them.
- Logs: `make logs` (`logs.sh`) follows the new lines from now on; `make logs-all` (`logs.sh --all`) shows
  the whole log. Both are `journalctl --user -u youtube-backup`.

On Windows (`server/scripts/windows/*.ps1`, run with `powershell -NoProfile -ExecutionPolicy Bypass -File <script>`
when `make` is not installed; `common.ps1` holds the shared paths and helpers):

- `install.ps1`: runs `token.ps1` and `zip-extension.ps1`, warns if `ffmpeg.exe` or `ffprobe.exe` is missing,
  downloads the latest `yt-dlp.exe` to `server\bin\`, runs `npm install` and `npm run build`, registers the
  scheduled task `youtube-backup` of the current user (at logon, no admin rights, no time limit, one instance)
  and starts it. The task runs `run.ps1` with the absolute path of `node` through
  `conhost.exe --headless`, so no window opens (a window that is closed would stop the server).
- `run.ps1`: runs `node <server>\dist\main.js` and starts it again 5 seconds after it stops (like
  `Restart=always`). Each output line is appended to `server\logs\server.log` (UTF-8, ignored by git) with the
  time in front; a log over 10 MB becomes `server.log.old` at the next start.
- `restart.ps1`: like `make restart`: token, zip, build, stops the task and every `node` running this server's
  `dist\main.js`, starts the task and reports whether the server runs.
- `uninstall.ps1`: stops and removes the task and `server\bin\yt-dlp.exe`; keeps everything else.
- `token.ps1` (`-New` replaces the token) and `zip-extension.ps1` (to `%USERPROFILE%\Downloads`, with `/` in the
  zip paths, which Firefox requires): the same as `token.sh` and `make zip-extension`.
- `logs.ps1` follows `server\logs\server.log` from now on; `logs.ps1 -All` prints all of it.

`.gitattributes` keeps LF line endings on the bash scripts and the `Makefile` in a Windows checkout.

- The README explains all of this for users.

## 12. Tests (`make test`)

Runner: Node's built-in `node:test` (no extra dependency). The tests live in `server/test/`, in the same
folders as the code they test in `server/src/`. `server/tsconfig.json` compiles both into `dist-test/` and
`server/package.json` `test` is `tsc && node --test "dist-test/test/**/*.test.js"`; the server itself is
built alone into `dist/` by `tsconfig.build.json`. No test uses the network.

| File (in `server/test/`) | Covers |
|---|---|
| `core/paths.test.ts` | `toolPath`: a tool in `bin/` (with `.exe` on Windows) is used by its path, else the bare name for `PATH` |
| `core/validation.test.ts` | the cover host allowlist and video ids |
| `http/server.test.ts` | a request becomes one file and nothing else, refused origins, the extension origin and token, the preflight, the log description, ignored ids, capped values, an existing request is never replaced |
| `pipeline/stageRunner.test.ts` | one song per tick, oldest first, the growing wait, **parking at the attempt limit**, a new runner (a restart) trying again, `giveUp`, a throwing stage, the spacing of the ticks |
| `pipeline/migrate.test.ts` | the old `metadata/` folders and retry list move into the work folders, once; folders with the earlier file names get the new ones, without overwriting |
| `download/downloadStage.test.ts` | with fake providers: delivery and the request removed last, a failure keeps the request, unusable files rejected, the next provider tried, `giveUp` only when all say gone, duplicates dropped |
| `download/providers/ytdlp.test.ts` | the neutral fields picked from an info json, the failure reason, `DOWNLOAD_PROVIDERS` |
| `gather/trackInfo.test.ts` | unit tests of the parser helpers; the sample table above; invariants over every fixture; the stale-subtitle cases |
| `gather/similarity.test.ts` | matches and rejections (remix vs original, `P!nk`/`Pink`, reordered words, release vs video durations) |
| `gather/metadataResolver.test.ts` | the chain order, gaps, skips, errors, thresholds, timeouts and budget, the registry |
| `gather/coverDownload.test.ts` | redirects: followed to allowed hosts, never requested to other hosts, a loop gives up |
| `gather/providers/http.test.ts` | a throttle spaces its calls; the interval comes from `<SERVICE>_INTERVAL_MS` |
| `gather/providers/providers.test.ts` | each provider alone, against responses recorded from the real services |
| `tag/gatherTag.test.ts` | the gather and tag stages on a generated 1-second mp3, with the **ffprobe check** (`YOUTUBE_ID`, `comment`, title, artist, album, date, track, disc, genre, `USLT` lyrics, cover stream), the cover order, the `.lrc`, `tags.json` and the `metadata/` answers, corrupted files, an interrupted run. Skipped with a message when `ffmpeg`/`ffprobe` are missing |
| `library/naming.test.ts` | `fitName` (with the Windows device names) and every `planMove` rule |
| `library/musicLibrary.test.ts` | `moveSong` on temp folders: move, collisions with the `.lrc`, duplicates, unfinished folders, stray `.lrc`, hand-placed files, deleted files in the index |

Test data: `server/test/fixtures/` (the 35 saved songs, read-only, in the file names used before the stages:
`data.json` is today's `extension.json` and `*.info.json` is today's `ytdlp.info.json`) and
`server/test/responses/` (real service responses; the LRCLIB lyrics were replaced by placeholder text and the
Deezer track response was trimmed). `server/test/support.ts` has the helpers and the paths of both
folders. The stage tests run in temp folders and never touch `server/work/`.

## 13. Design decisions and known limitations

Decisions:
- The server is separate stages that share only folders (section 4), so each can be replaced alone. They run
  in one process: three timers, not three services.
- A song is one file or one folder that moves between stage folders with a rename, not a line in a shared
  list: a list would be appended by one part while another rewrites it, and it could carry neither the
  extension's data nor a per-song error.
- Retries are counted in memory and stop at a limit; only a restart starts them again. Nothing outside is
  asked faster than its configured interval.
- The music folder is not migrated, retagged or re-resolved later; a rename only happens on a collision.
- Providers: only keyless services, so nothing needs an account. A provider that needs a key would be one
  more file in `gather/providers/` plus one entry in its `index.ts`, unavailable while its key is unset.
- Collisions: artist added only when needed, to both files; the same artist gets a hint (version marker, then
  album, then year) on both files, and a counter only if no hint differs; names compared in lowercase, ids
  exactly; the title part capped at 100 characters with `..` (suffixes not counted, 250-byte cap on the whole).
- Titles keep `(feat. X)` (normalized) while the artists tag also lists X; providers are searched without it.
- `Director's Cut` stays in the title. The `X - ` prefix is always removed from plain video titles.
- Duration comes from the file, else YouTube; never from a provider. Strict duration check only for Topic
  releases (a 0.1 confidence penalty for a plain video more than 30 s off).
- The parser is the only source of title and artists; providers never change them.
- Plain lyrics in the `USLT` tag, timed lyrics in a `.lrc` with the same base name as the mp3.
- A failure in any stage leaves the song in that stage's folder with `<id>.error.txt` (section 9).
- Covers: provider covers first, Google/YouTube only as a fallback.
- The endpoint trusts an origin check plus a shared token, not the extension's id: Firefox gives each
  install a random `moz-extension://` UUID, so the token is what survives a reinstall.
- The index lives in the server folder, not in the music folder.

Known limitations:
- MusicBrainz's data for the sample song `Stay With Me` has no 2014 studio recording, so its best accepted
  match is a 2024 re-release, and its year wins over iTunes's correct 2014 whenever it matches. MusicBrainz
  is off until `MUSICBRAINZ_CONTACT` is set.
- Jaro-Winkler can still score a one-word title about 0.87 against a longer title that starts with it
  (`Stay` / `Stay With Me`) when the artist is the same.
- A parked song is only tried again after a restart; nothing reports it except the log and its
  `<id>.error.txt`.
- The throttles space requests inside this one process. A second server started next to it (`WORK_DIR`) has
  its own.
- One song per stage at a time: a long download delays the downloads behind it (not their tagging).

