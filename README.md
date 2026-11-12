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

Linux with systemd, Firefox, Node 22, `ffmpeg`, `ffprobe` and `curl`.

## Install

```bash
make install            # installs yt-dlp locally, builds the server, starts the service
make zip-extension      # creates ~/Downloads/firefoxExtension.zip
```

Then load the extension in Firefox (below), open music.youtube.com and play a song. The finished file appears
in your music folder (`MUSIC_DIR`, else your XDG music folder, else `~/Music`).

## Commands

Run from the project root (`make help` lists them):

- `make install`: installs yt-dlp locally, builds the server and registers the service.
- `make restart`: rebuilds and restarts the service.
- `make uninstall`: removes the service and the local yt-dlp (your music is kept).
- `make test`: builds the server and runs its tests.
- `make zip-extension`: zips the extension to `~/Downloads`.

Logs: `journalctl --user -u youtube-backup`. Settings go in `server/.env`; see [SPEC.md](SPEC.md) for the
variables.

## How it is built

The server is four parts that never call each other. Each one only reads the folder the previous one filled
(under `server/work/`), so any of them can be replaced alone:

| Part | Reads | Writes |
|---|---|---|
| HTTP endpoint | the extension's request | `requests/<id>.json` |
| download stage | `requests/` | `downloaded/<id>/` (the audio, through a download provider: yt-dlp today) |
| gather stage | `downloaded/` | `gathered/<id>/` (every tag value, the cover, the lyrics) |
| tag stage | `gathered/` | the mp3 in your music folder, and `done/<id>/` |

## When a song does not arrive

Look for it in `server/work/`: the folder it sits in tells you which part failed, and `<id>.error.txt` next
to it says why. After a few attempts the server leaves the song alone; `make restart` makes it try again.
To give up on a song, delete its file in `requests/` or its folder.

## Load the Firefox extension

1. Open `about:debugging#/runtime/this-firefox` in Firefox.
2. Click **Load Temporary Add-on...**.
3. Select `~/Downloads/firefoxExtension.zip` (selecting `firefoxExtension/manifest.json` directly also works).

Temporary add-ons are removed when Firefox closes, so repeat these steps after restarting the browser.
