Código para download de musicas do music.youtube

## Server

The server (in `server/`) receives the song playing in YouTube Music from the Firefox extension, downloads it with yt-dlp, tags it and moves it to your music folder. It needs Node 22, `ffmpeg` and `ffprobe`.

### Commands

Run from the project root (`make help` lists them):

- `make install`: installs yt-dlp locally, builds the server and registers the systemd user service.
- `make restart`: rebuilds and restarts the service.
- `make test`: builds the server and runs its tests (`node:test`; the ffprobe tests are skipped if `ffmpeg`/`ffprobe` are missing).

### Settings (`server/.env`)

Copy `server/.env.example` to `server/.env` and uncomment what you want to change, then run `make restart`. Real environment variables win over the file, and `.env` is ignored by git. The variables are:

| Variable | Default | Used for |
|---|---|---|
| `PORT` | `8080` | server port |
| `MUSIC_DIR` | XDG music folder, then `~/Music` | where finished songs go |
| `METADATA_PROVIDERS` | `musicbrainz,itunes,deezer,lrclib,ytdlpInfo` | providers and their order |
| `METADATA_MIN_CONFIDENCE` | `0.85` | minimum match confidence |
| `METADATA_TIMEOUT_MS` | `10000` | per-provider request timeout |
| `MUSICBRAINZ_CONTACT` | (none) | contact in the MusicBrainz `User-Agent`; required for that provider |
| `ITUNES_COUNTRY` | `US` | iTunes store country |
| `LASTFM_API_KEY`, `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET`, `DISCOGS_TOKEN`, `ACOUSTID_API_KEY` | (none) | providers that need a key |

### How songs are saved

- Each song is downloaded to `server/metadata/<videoId>/`, tagged, and then moved to the music folder as `<title>.mp3`. The artist is added to the name only when two songs have the same title.
- The video id is not in the file name. It is stored in the file's tags (`YOUTUBE_ID`, and in the `comment` URL), so it can be read back later.
- `server/musicIndex.json` remembers which song went to which file, to detect duplicates and name collisions. Songs whose file is gone from the music folder are forgotten.

### `tagError.txt`

If tagging fails, the mp3 stays in `server/metadata/<videoId>/` together with a `tagError.txt` holding the error, and it is not moved to the music folder. Fix the cause (for example install `ffmpeg`), then delete `tagError.txt`; the next download moves the file (or run `node dist/downloader.js` in `server/`).

### Retry list

`server/src/musicBackup.txt` holds the ids that failed to download. The server retries the whole list every time it starts, so after `make restart` every id in it is downloaded again.

### Test samples

`server/test/fixtures/` holds saved `data.json` and yt-dlp info files of real songs. The tests read them and never change them; new downloads go to `server/metadata/`.

## Firefox extension

### Zip the extension to the Downloads folder

Run from the project root. The files must be at the root of the zip (not inside a folder), so the command enters `firefoxExtension` first:

```bash
cd firefoxExtension
zip -r ~/Downloads/firefoxExtension.zip .
```

If a zip with that name already exists, `zip` updates it in place. Remove the old one first (`rm ~/Downloads/firefoxExtension.zip`) for a clean archive.

### Load it as a temporary add-on

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select `~/Downloads/firefoxExtension.zip` (selecting `firefoxExtension/manifest.json` directly also works, without zipping).

Temporary add-ons are removed when Firefox closes, so repeat these steps after restarting the browser.
