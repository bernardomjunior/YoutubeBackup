# YoutubeBackup: plan

What is not built yet. How the project works today is in [SPEC.md](SPEC.md); the section numbers below
refer to it. Nothing here is implemented.

## F1. Providers that need a key (phase 2)
Same contract as the phase 1 providers (`requiresKey: true`, SPEC section 8), not registered by default and
skipped silently when their variable is missing. They are registered in `metadataProviders/index.ts` and
selected with `METADATA_PROVIDERS`. Start only after you agree to create the accounts/keys:

| File | Service | Variable(s) | Would give |
|---|---|---|---|
| `lastfm.ts` | Last.fm | `LASTFM_API_KEY` | genres |
| `spotify.ts` | Spotify | `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` | cover, popularity |
| `discogs.ts` | Discogs | `DISCOGS_TOKEN` | older releases |

Each one gets its own recorded-response test, like the phase 1 providers.

## F2. Audio fingerprint matching
Only if text search proves too weak: fingerprint the audio with Chromaprint `fpcalc` and ask the AcoustID API
(free key, `ACOUSTID_API_KEY`) for a MusicBrainz id (`acoustid.ts`). It needs `fpcalc` installed, which is a
new tool on your system, so it is asked about before it is added.

## F3. Re-download everything (one-time operation)
Rebuild the library with the current naming and tagging:
1. Append every id from `server/test/fixtures/` to `server/src/musicBackup.txt` (skipping ids already there,
   such as `pFoja4b0ZFo`; ids must be valid, one per line).
2. Empty the music folder (the index drops the entries whose files are gone).
3. Run `make restart`. On start the server retries the whole list with the new naming and tagging (SPEC
   section 4). A failed id stays in the list for the next start.

This empties your music folder, so it is only run after you confirm. Set `MUSICBRAINZ_CONTACT` first if you
want MusicBrainz used for these songs.

## F4. Rebuild `musicIndex.json`
If the index is lost, rebuild it by scanning the music folder and reading each file's id with `getVideoId`
(and its title, artist, album, year from the tags). Today a lost index only means collisions are no longer
detected for the files already in the folder (they count as hand-placed files).

## F5. Extension fixes
- The stale subtitle: `YoutubeDownloader.js` reads the player bar one second after the URL changes. A later
  fix could re-read until the title in the player bar matches, or send only the title. With the parser
  preferring yt-dlp this matters less.
- The manifest asks for permissions the scripts do not use (`activeTab`, `webNavigation`, `ipinfo.io`).

## F6. Ideas from the known limitations (not decided)
- Prefer the earliest plausible year across providers when they disagree.
- Reject a candidate whose title is only a prefix of the query title unless the album or duration confirms it.
