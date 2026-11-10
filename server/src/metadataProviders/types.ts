/** What we know about the song before asking any provider. */
export interface TrackQuery {
	videoId: string
	title: string              // parseTrack's searchTitle: cleaned, without the "(feat. X)" group
	artist?: string            // first artist
	album?: string             // Topic releases only
	durationSec?: number       // from the mp3 file, else from YouTube; never from a provider
	kind: "release" | "video"  // Topic release or plain music video
	known?: Partial<TrackMetadata>     // what earlier providers already filled in
	baseline?: Partial<TrackMetadata>  // what the parser/yt-dlp already knows (album, year); used by ytdlpInfo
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
	/** Stable id used in env config and in resolved.json, e.g. "musicbrainz". */
	readonly name: string
	/** True if it needs an API key/token; such providers are phase 2. */
	readonly requiresKey: boolean
	/** Fields it can supply, so the resolver can skip it when they are all filled already. */
	readonly provides: ReadonlyArray<keyof TrackMetadata>
	/** False when its key/contact is missing; the resolver then skips it without an error. */
	isAvailable(): boolean
	/** Never throws: every failure is returned as { status: "error" }. Must honor `signal`. */
	lookup(query: TrackQuery, signal: AbortSignal): Promise<ProviderResult>
}
