import { judge } from "../similarity.js"
import { asRecord, clean, fetchJson, positiveInt, serviceThrottle } from "./http.js"
import type { MetadataProvider } from "./types.js"

/** LRCLIB publishes no limit; one request per second is polite (`LRCLIB_INTERVAL_MS`). */
const throttle = serviceThrottle("lrclib", 1000)

const MAX_LYRICS = 100_000

const lrclib: MetadataProvider = {
	name: "lrclib",
	requiresKey: false,
	provides: ["lyrics", "syncedLyrics"],
	isAvailable: () => true,
	async lookup(query, signal) {
		// LRCLIB matches on artist, title, album and duration, so it needs the album an earlier provider found
		const album = query.known?.album ?? query.album
		if (!query.artist || !album || !query.durationSec) return { status: "no-match" }

		const params = new URLSearchParams({
			track_name: query.title, artist_name: query.artist, album_name: album,
			duration: String(Math.round(query.durationSec)),
		})
		await throttle.wait()
		const response = await fetchJson(`https://lrclib.net/api/get?${params}`, signal, { "User-Agent": "YoutubeBackup/1.0" })
		if (response.status === "error") return response
		if (response.status === "notfound") return { status: "no-match" }

		const data = asRecord(response.data)
		const title = clean(data?.trackName)
		const artist = clean(data?.artistName)
		if (!data || data.instrumental === true || !title || !artist) return { status: "no-match" }
		const verdict = judge(query, { title, artists: [artist], durationSec: positiveInt(data.duration) })
		if (!verdict.accepted) return { status: "no-match" }

		const lyrics = clean(data.plainLyrics, MAX_LYRICS)
		const syncedLyrics = clean(data.syncedLyrics, MAX_LYRICS)
		if (!lyrics && !syncedLyrics) return { status: "no-match" }
		return { status: "match", confidence: verdict.confidence, metadata: { ...(lyrics && { lyrics }), ...(syncedLyrics && { syncedLyrics }) } }
	},
}

export default lrclib
