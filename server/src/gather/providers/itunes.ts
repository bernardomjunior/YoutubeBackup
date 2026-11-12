import { judge } from "../similarity.js"
import { asArray, asRecord, clean, fetchJson, positiveInt, serviceThrottle, yearOf } from "./http.js"
import type { MetadataProvider, ProviderResult, TrackMetadata, TrackQuery } from "./types.js"

/** The iTunes Search API allows about 20 requests per minute (`ITUNES_INTERVAL_MS`). */
const throttle = serviceThrottle("itunes", 3000)

/** Artwork comes as 100x100; the same URL with a bigger size gives a 600x600 image. */
const bigger = (url: string): string => url.replace(/\/\d+x\d+bb\.(jpg|png)$/, "/600x600bb.$1")

async function search(term: string, query: TrackQuery, signal: AbortSignal): Promise<ProviderResult> {
	const params = new URLSearchParams({
		term, media: "music", entity: "song", limit: "5", country: process.env.ITUNES_COUNTRY?.trim() || "US",
	})
	await throttle.wait()
	const response = await fetchJson(`https://itunes.apple.com/search?${params}`, signal)
	if (response.status === "error") return response
	if (response.status === "notfound") return { status: "no-match" }

	let best: { confidence: number; metadata: Partial<TrackMetadata> } | undefined
	for (const raw of asArray(asRecord(response.data)?.results)) {
		const result = asRecord(raw)
		const title = clean(result?.trackName)
		const artist = clean(result?.artistName)
		if (!result || result.kind !== "song" || !title || !artist) continue
		const millis = positiveInt(result.trackTimeMillis)
		const verdict = judge(query, {
			title, artists: [artist], album: clean(result.collectionName), durationSec: millis && millis / 1000,
			versionText: clean(result.collectionName),
		})
		if (!verdict.accepted || (best && verdict.confidence <= best.confidence)) continue

		const artwork = clean(result.artworkUrl100, 1000)
		const genre = clean(result.primaryGenreName)
		const metadata: Partial<TrackMetadata> = {
			album: clean(result.collectionName),
			year: yearOf(result.releaseDate),
			trackNumber: positiveInt(result.trackNumber),
			trackTotal: positiveInt(result.trackCount),
			discNumber: positiveInt(result.discNumber),
			genres: genre ? [genre] : undefined,
			coverUrl: artwork && bigger(artwork),
			ids: { itunesTrack: String(result.trackId ?? "") },
		}
		for (const key of Object.keys(metadata) as (keyof TrackMetadata)[]) if (metadata[key] === undefined || metadata[key] === "") delete metadata[key]
		best = { confidence: verdict.confidence, metadata }
	}
	return best ? { status: "match", ...best } : { status: "no-match" }
}

const itunes: MetadataProvider = {
	name: "itunes",
	requiresKey: false,
	provides: ["album", "year", "trackNumber", "trackTotal", "discNumber", "genres", "coverUrl", "ids"],
	isAvailable: () => true,
	async lookup(query, signal) {
		if (!query.artist) return { status: "no-match" }
		const first = await search(`${query.artist} ${query.title}`, query, signal)
		if (first.status !== "no-match") return first
		const shorter = query.title.replace(/\s*[([][^)\]]*[)\]]/g, "").trim()
		return shorter && shorter !== query.title ? search(`${query.artist} ${shorter}`, query, signal) : first
	},
}

export default itunes
