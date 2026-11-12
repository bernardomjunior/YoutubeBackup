/**
 * The file names inside a song's folder and the shape of tags.json. These files are the only
 * thing two stages have in common: a stage is free to change as long as it still reads and
 * writes them as described here. Each JSON file of raw data is named after where it came from.
 */

/** What the extension saw, copied from `requests/<id>.json` by the download stage. */
export const EXTENSION_FILE = "extension.json"
/** The downloaded audio, untagged. Written by the download stage, removed by the tag stage. */
export const AUDIO_FILE = "audio.mp3"
/**
 * Every value the tag stage writes, merged from the parser and the metadata providers; written
 * last by the gather stage.
 */
export const TAGS_FILE = "tags.json"
/** What each metadata provider answered, one `<provider>.json` per provider asked (gather stage). */
export const METADATA_DIR = "metadata"

/**
 * The download provider's `SourceInfo` plus `provider`, named after that provider (`ytdlp.json`).
 * A download provider may not be called "extension" or "tags".
 */
export const sourceFileName = (provider: string): string => `${provider}.json`

/**
 * The download provider's file among a folder's `files`: the one `<name>.json` that is neither
 * extension.json nor tags.json. Raw files a provider keeps (`ytdlp.info.json`) have a second dot
 * and are not it; the metadata providers' files are in their own folder.
 */
export function findSourceFile(files: string[]): string | undefined {
	return files.find((f) => /^[\w-]+\.json$/.test(f) && f !== EXTENSION_FILE && f !== TAGS_FILE)
}
/** The thumbnail the download provider saved, if any: the last choice for the cover. */
export const SOURCE_THUMBNAIL_FILE = "source-thumbnail.jpg"
/** The cover the gather stage downloaded (a provider's, else the extension's thumbnail). */
export const COVER_FILE = "cover.jpg"
/** The timed lyrics (LRC, UTF-8 without BOM), written by the gather stage when found. */
export const LRC_FILE = "lyrics.lrc"
/** The tagged audio, written by the tag stage and moved to the music folder. */
export const TAGGED_FILE = "tagged.mp3"

/** The song as the HTTP server recorded it. Only `videoId` is always there. */
export interface SongRequest {
	videoId: string
	title?: string
	author?: string
	album?: string
	year?: string
	thumbnail?: string
}

/** tags.json: the final values of a song. The tag stage writes exactly these and looks nothing up. */
export interface TrackFile {
	videoId: string
	title: string
	/** All artists; `artist` is the same list joined for the tag. */
	artists: string[]
	artist?: string
	albumArtist?: string
	album?: string
	year?: string
	/** "Live", "Remix"...: used for the file name when two songs share a title. */
	versionTag?: string
	trackNumber?: number
	trackTotal?: number
	discNumber?: number
	genres?: string[]
	isrc?: string
	/** Ids at the providers, e.g. `musicbrainzRecording`. */
	ids?: Record<string, string>
	/** Plain lyrics, for the tag. */
	lyrics?: string
	/** True when lyrics.lrc was written. */
	hasLrc: boolean
	/** File name of the cover inside the folder, when there is one. */
	cover?: string
	/** Which metadata provider supplied each field. */
	sources: Record<string, string>
}

const text = (x: unknown): string | undefined => (typeof x === "string" && x ? x : undefined)
const count = (x: unknown): number | undefined => (typeof x === "number" && Number.isInteger(x) && x > 0 ? x : undefined)
const texts = (x: unknown): string[] => (Array.isArray(x) ? x.filter((v): v is string => typeof v === "string" && v !== "") : [])

/**
 * Reads tags.json's parsed content, keeping only well-formed values (the file can be edited by
 * hand). Returns undefined when the video id or the title is missing: such a song cannot be tagged.
 */
export function toTrackFile(value: Record<string, unknown>): TrackFile | undefined {
	const videoId = text(value.videoId)
	const title = text(value.title)
	if (!videoId || !title) return undefined
	const ids: Record<string, string> = {}
	if (value.ids && typeof value.ids === "object") {
		for (const [key, id] of Object.entries(value.ids)) if (typeof id === "string" && id) ids[key] = id
	}
	const sources: Record<string, string> = {}
	if (value.sources && typeof value.sources === "object") {
		for (const [key, name] of Object.entries(value.sources)) if (typeof name === "string") sources[key] = name
	}
	const genres = texts(value.genres)
	// A cover name is used as a path inside the folder, so it must be a plain file name
	const cover = text(value.cover)
	return {
		videoId, title,
		artists: texts(value.artists),
		artist: text(value.artist),
		albumArtist: text(value.albumArtist),
		album: text(value.album),
		year: text(value.year),
		versionTag: text(value.versionTag),
		trackNumber: count(value.trackNumber),
		trackTotal: count(value.trackTotal),
		discNumber: count(value.discNumber),
		genres: genres.length ? genres : undefined,
		isrc: text(value.isrc),
		ids: Object.keys(ids).length ? ids : undefined,
		lyrics: text(value.lyrics),
		hasLrc: value.hasLrc === true,
		cover: cover && /^[\w.-]+\.jpg$/.test(cover) ? cover : undefined,
		sources,
	}
}
