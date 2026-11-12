# YoutubeBackup

YoutubeBackup saves the songs you listen to on [YouTube Music](https://music.youtube.com) as tagged mp3
files in your music folder, without you doing anything besides listening.

A **Firefox extension** notices which song is playing and reports it to a **local server**, which downloads
the audio with [yt-dlp](https://github.com/yt-dlp/yt-dlp), names and tags the file, and moves it to your
music folder.

## What it does

- Downloads each song you play as an mp3, one at a time, in the background (a systemd user service that
  starts at boot).
- Names the file with the clean title only (`Stay With Me.mp3`). The artist is added to the name only when two
  songs have the same title, and nothing already in your music folder is overwritten.
- Cleans the title and finds the artists, removing noise like `(Official Video)` and keeping `(Live)`,
  `(Remix)` and `(feat. X)`.
- Fills the tags from free online services that need no account: album, release year, track and disc number,
  genre, ISRC, a square album cover and lyrics (iTunes, Deezer, LRCLIB, and MusicBrainz once you set
  `MUSICBRAINZ_CONTACT`). Songs with no match are tagged with what YouTube knows.
- Saves timed lyrics next to the song as a `.lrc` file with the same name.
- Keeps the YouTube video id inside the file's tags, not in its name.
- Skips songs already in your library. A failed song is tried again a few times with a growing wait, then
  left alone until the server restarts, so no outside service is asked over and over.
- Spaces out its requests: every outside service has a minimum interval you can change.

How it all works, with every rule and setting, is in [SPEC.md](SPEC.md).

## Requirements

Linux with systemd, Firefox, Node 22, `ffmpeg`, `ffprobe`, `curl` and `zip`.

## Install

```bash
make install    # creates the extension token, zips the extension, installs yt-dlp, builds and starts the service
```

Then load the extension in Firefox (below), open music.youtube.com and play a song. The finished file appears
in your music folder (`MUSIC_DIR`, else your XDG music folder, else `~/Music`).

## Security

The server listens on your computer only (`127.0.0.1`) and accepts requests only from YouTube Music and Firefox
extensions. On top of that, the extension sends a secret token that other extensions do not know. `make token`
(run by `make install` and `make restart`) creates it in `server/.env` and copies it to
`firefoxExtension/token.js`; both files stay out of git. To replace the token, run
`server/scripts/token.sh --new`, then `make restart`, then reload the extension.

## Commands

Run from the project root (`make help` lists them):

- `make install`: creates the token, zips the extension, installs yt-dlp locally, builds the server and
  registers the service.
- `make restart`: refreshes the token and the extension zip, rebuilds and restarts the service.
- `make uninstall`: removes the service and the local yt-dlp (your music is kept).
- `make token`: creates the extension token, or keeps the existing one.
- `make zip-extension`: zips the extension (with its token) to `~/Downloads`.
- `make logs`: follows the service log from now on (Ctrl+C stops). Each song played shows up as
  `<id> "Title" by Artist: requested`.
- `make logs-all`: shows the whole service log.
- `make test`: builds the server and runs its tests.

Settings go in `server/.env` (see `server/.env.example`, and [SPEC.md](SPEC.md) for every variable).

## How it is built

The server is four parts that never call each other. Each one only reads the folder the previous one filled
(under `server/work/`), so any of them can be replaced alone:

| Part | Reads | Writes |
|---|---|---|
| HTTP endpoint | the extension's request | `requests/<id>.json` |
| download stage | `requests/` | `downloaded/<id>/` (the audio, through a download provider: yt-dlp today) |
| gather stage | `downloaded/` | `gathered/<id>/` (every tag value, the cover, the lyrics) |
| tag stage | `gathered/` | the mp3 in your music folder, and `done/<id>/` |

Only services that need no account are used today. Others could be added as providers later, each one turned
off until its key is set: Last.fm (genres), Spotify (album and release data), Discogs (releases and genres),
AcoustID (recognizes a song from its audio when the title is unclear) and Genius (lyrics). On the download side,
yt-dlp is the only tool; another one would be a new download provider.

## When a song does not arrive

Look for it in `server/work/`: the folder it sits in tells you which part failed, and `<id>.error.txt` next
to it says why. After a few attempts the server leaves the song alone; `make restart` makes it try again.
To give up on a song, delete its file in `requests/` or its folder.

## Load the Firefox extension

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select `~/Downloads/firefoxExtension.zip` (selecting `firefoxExtension/manifest.json` directly also works).

Temporary add-ons are removed when Firefox closes, so repeat these steps after restarting the browser. Reload
the extension too after the token changes.

If nothing shows up in `make logs` while a song plays, the requests are not reaching the server: click
**Inspect** next to the extension on that page and look at its console.
