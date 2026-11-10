import { judge, stringScore, versionWords } from "../similarity.js"
import { asArray, asRecord, clean, createThrottle, fetchJson, positiveInt, yearOf } from "./http.js"
import type { MetadataProvider, ProviderResult, TrackMetadata, TrackQuery } from "./types.js"

/** MusicBrainz allows 1 request per second. Exported so tests can turn the wait off. */
export const throttle = createThrottle(1000)

const LUCENE_SPECIAL = /[+\-!(){}[\]^"~*?:\\/&|]/g
const escapeLucene = (value: string): string => value.replace(LUCENE_SPECIAL, "\\$&")

/** The title without its bracket groups, for the retry (`Triumph (DJ Cat Bachata Remix)` becomes `Triumph`). */
const withoutBrackets = (title: string): string => title.replace(/\s*[([][^)\]]*[)\]]/g, "").trim()

function buildQuery(title: string, artist: string, album?: string): string {
	let query = `recording:"${escapeLucene(title)}" AND artist:"${escapeLucene(artist)}"`
	if (album) query += ` AND release:"${escapeLucene(album)}"`
	// Unofficial releases (bootlegs) only add noise
	return `${query} AND status:official`
}

interface Release {
	id?: string
	title?: string
	date?: string
	primary?: string
	secondary: string[]
	artists: string[]
	medium?: Record<string, unknown>
}

/** Secondary release types that mean the recording is another version of the song. */
const OTHER_VERSION_TYPES = ["live", "dj-mix", "remix", "demo", "mixtape/street"]

function readRelease(raw: unknown): Release | undefined {
	const release = asRecord(raw)
	if (!release) return undefined
	const status = clean(release.status)
	if (status && status.toLowerCase() !== "official") return undefined
	const group = asRecord(release["release-group"])
	return {
		id: clean(release.id),
		title: clean(release.title),
		date: clean(release.date),
		primary: clean(group?.["primary-type"])?.toLowerCase(),
		secondary: asArray(group?.["secondary-types"]).map((t) => clean(t)?.toLowerCase() ?? ""),
		artists: asArray(release["artist-credit"]).map((c) => clean(asRecord(c)?.name) ?? "").filter(Boolean),
		medium: asRecord(asArray(release.media)[0]),
	}
}

/** Lower is better: the requested album, then a plain Album/Single/EP, then a dated and early release. */
function releaseRank(release: Release, query: TrackQuery): [number, number, number, string] {
	const albumMatch = query.album && release.title && stringScore(query.album, release.title) >= 0.85 ? 0 : 1
	const plain = ["album", "single", "ep"].includes(release.primary ?? "") && release.secondary.length === 0 ? 0 : 1
	return [albumMatch, plain, release.date ? 0 : 1, release.date ?? "9999"]
}

const compareRanks = (a: ReturnType<typeof releaseRank>, b: ReturnType<typeof releaseRank>): number =>
	a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3].localeCompare(b[3])

/** Turns one recording of the search response into metadata, or undefined if it is not the song. */
function evaluate(raw: unknown, query: TrackQuery): { confidence: number; metadata: Partial<TrackMetadata> } | undefined {
	const recording = asRecord(raw)
	const title = clean(recording?.title)
	if (!recording || !title || recording.video === true) return undefined // a music video, not the song

	const artists = asArray(recording["artist-credit"]).map((c) => clean(asRecord(c)?.name) ?? "").filter(Boolean)
	const length = positiveInt(recording.length)
	const verdict = judge(query, {
		title, artists, durationSec: length && length / 1000, versionText: clean(recording.disambiguation),
	})
	if (!verdict.accepted) return undefined

	const wanted = versionWords(query.title)
	const releases = asArray(recording.releases).map(readRelease).filter((r): r is Release => !!r)
		.filter((r) => !r.secondary.some((t) => OTHER_VERSION_TYPES.includes(t) && !wanted.has(t)))
	const release = releases.sort((a, b) => compareRanks(releaseRank(a, query), releaseRank(b, query)))[0]
	if (!release) return undefined // only bootlegs, live albums and DJ mixes

	const metadata: Partial<TrackMetadata> = {
		album: release.title,
		year: yearOf(recording["first-release-date"]) ?? yearOf(release.date),
		isrc: clean(asArray(recording.isrcs)[0]),
		ids: { musicbrainzRecording: clean(recording.id) ?? "" },
	}
	const albumArtist = release.artists.join(", ")
	if (albumArtist && albumArtist !== "Various Artists") metadata.albumArtist = albumArtist
	const track = asRecord(asArray(release.medium?.track)[0])
	metadata.trackNumber = positiveInt(track?.number)
	metadata.trackTotal = positiveInt(release.medium?.["track-count"])
	metadata.discNumber = positiveInt(release.medium?.position)
	const genres = asArray(recording.tags).map(asRecord).filter((t) => t && clean(t.name))
		.sort((a, b) => (positiveInt(b!.count) ?? 0) - (positiveInt(a!.count) ?? 0))
		.slice(0, 3).map((t) => clean(t!.name)!)
	if (genres.length) metadata.genres = genres
	if (release.id) {
		metadata.ids!.musicbrainzRelease = release.id
		// Built, not fetched: it can 404, and the cover download then moves on
		metadata.coverUrl = `https://coverartarchive.org/release/${release.id}/front`
	}
	// Drop fields that stayed empty
	for (const key of Object.keys(metadata) as (keyof TrackMetadata)[]) if (metadata[key] === undefined || metadata[key] === "") delete metadata[key]
	return { confidence: verdict.confidence, metadata }
}

async function search(title: string, query: TrackQuery, signal: AbortSignal): Promise<ProviderResult> {
	const params = new URLSearchParams({
		query: buildQuery(title, query.artist!, query.album), limit: "10", fmt: "json",
	})
	await throttle.wait()
	const response = await fetchJson(`https://musicbrainz.org/ws/2/recording?${params}`, signal, {
		"User-Agent": `YoutubeBackup/1.0 ( ${process.env.MUSICBRAINZ_CONTACT} )`,
	})
	if (response.status === "error") return response
	if (response.status === "notfound") return { status: "no-match" }

	let best: ReturnType<typeof evaluate>
	for (const recording of asArray(asRecord(response.data)?.recordings)) {
		const candidate = evaluate(recording, query)
		if (candidate && (!best || candidate.confidence > best.confidence)) best = candidate
	}
	return best ? { status: "match", ...best } : { status: "no-match" }
}

const musicbrainz: MetadataProvider = {
	name: "musicbrainz",
	requiresKey: false,
	provides: ["album", "albumArtist", "year", "trackNumber", "trackTotal", "discNumber", "genres", "isrc", "coverUrl", "ids"],
	// The contact goes in the User-Agent; without it the provider is unavailable
	isAvailable: () => !!process.env.MUSICBRAINZ_CONTACT?.trim(),
	async lookup(query, signal) {
		if (!query.artist) return { status: "no-match" }
		const first = await search(query.title, query, signal)
		if (first.status !== "no-match") return first
		const shorter = withoutBrackets(query.title)
		// The version check still uses the full title, so a remix never matches the original
		return shorter && shorter !== query.title ? search(shorter, query, signal) : first
	},
}

export default musicbrainz
