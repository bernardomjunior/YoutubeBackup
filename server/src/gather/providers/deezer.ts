import { judge } from "../similarity.js"
import { asArray, asRecord, clean, fetchJson, positiveInt, serviceThrottle, yearOf } from "./http.js"
import type { MetadataProvider, ProviderResult, TrackMetadata, TrackQuery } from "./types.js"

/** Deezer allows 50 requests per 5 seconds; this stays far below it (`DEEZER_INTERVAL_MS`). */
const throttle = serviceThrottle("deezer", 500)

/** Reads what `GET /track/<id>` adds to a search hit: position, disc, release date, ISRC, bigger cover. */
function readTrack(data: unknown): Partial<TrackMetadata> {
	const track = asRecord(data)
	const album = asRecord(track?.album)
	return {
		isrc: clean(track?.isrc),
		trackNumber: positiveInt(track?.track_position),
		discNumber: positiveInt(track?.disk_number),
		year: yearOf(track?.release_date) ?? yearOf(album?.release_date),
		coverUrl: clean(album?.cover_xl, 1000),
	}
}

async function search(term: string, query: TrackQuery, signal: AbortSignal): Promise<ProviderResult> {
	// Deezer's advanced syntax (artist:"..." track:"...") returned nothing in practice; a plain query works
	await throttle.wait()
	const response = await fetchJson(`https://api.deezer.com/search?${new URLSearchParams({ q: term, limit: "5" })}`, signal)
	if (response.status === "error") return response
	if (response.status === "notfound") return { status: "no-match" }

	let best: { confidence: number; hit: Record<string, unknown> } | undefined
	for (const raw of asArray(asRecord(response.data)?.data)) {
		const hit = asRecord(raw)
		const title = clean(hit?.title)
		const artist = clean(asRecord(hit?.artist)?.name)
		if (!hit || !title || !artist) continue
		const album = clean(asRecord(hit.album)?.title)
		const duration = positiveInt(hit.duration)
		const verdict = judge(query, { title, artists: [artist], album, durationSec: duration, versionText: album })
		if (verdict.accepted && (!best || verdict.confidence > best.confidence)) best = { confidence: verdict.confidence, hit }
	}
	if (!best) return { status: "no-match" }

	const album = asRecord(best.hit.album)
	const metadata: Partial<TrackMetadata> = {
		album: clean(album?.title),
		isrc: clean(best.hit.isrc),
		coverUrl: clean(album?.cover_xl, 1000) ?? clean(album?.cover_big, 1000),
		ids: { deezer: String(best.hit.id ?? "") },
	}
	// A second request for the track number and release date; if it fails the search data is still used
	const id = positiveInt(best.hit.id)
	if (id) {
		await throttle.wait()
		const detail = await fetchJson(`https://api.deezer.com/track/${id}`, signal)
		if (detail.status === "ok") {
			for (const [key, value] of Object.entries(readTrack(detail.data))) if (value !== undefined) (metadata as Record<string, unknown>)[key] = value
		}
	}
	for (const key of Object.keys(metadata) as (keyof TrackMetadata)[]) if (metadata[key] === undefined || metadata[key] === "") delete metadata[key]
	return { status: "match", confidence: best.confidence, metadata }
}

const deezer: MetadataProvider = {
	name: "deezer",
	requiresKey: false,
	provides: ["album", "year", "trackNumber", "discNumber", "isrc", "coverUrl", "ids"],
	isAvailable: () => true,
	async lookup(query, signal) {
		if (!query.artist) return { status: "no-match" }
		const first = await search(`${query.artist} ${query.title}`, query, signal)
		if (first.status !== "no-match") return first
		const shorter = query.title.replace(/\s*[([][^)\]]*[)\]]/g, "").trim()
		return shorter && shorter !== query.title ? search(`${query.artist} ${shorter}`, query, signal) : first
	},
}

export default deezer
