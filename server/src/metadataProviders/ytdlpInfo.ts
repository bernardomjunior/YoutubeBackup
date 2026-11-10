import type { MetadataProvider, TrackMetadata } from "./types.js"

/**
 * The baseline, no network: what the parser already took from yt-dlp's info json (album and release
 * year for Topic releases, else the upload year as the last resort). Always last in the chain, so it
 * only fills what the other providers left empty.
 */
const ytdlpInfo: MetadataProvider = {
	name: "ytdlpInfo",
	requiresKey: false,
	provides: ["album", "year"],
	isAvailable: () => true,
	async lookup(query) {
		const metadata: Partial<TrackMetadata> = {}
		if (query.baseline?.album) metadata.album = query.baseline.album
		if (query.baseline?.year) metadata.year = query.baseline.year
		return Object.keys(metadata).length ? { status: "match", confidence: 1, metadata } : { status: "no-match" }
	},
}

export default ytdlpInfo
