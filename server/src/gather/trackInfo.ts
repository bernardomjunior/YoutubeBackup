/**
 * Pure parser (no I/O) that turns what the extension saw (`data`: extension.json) and what the
 * download provider reported (`info`: ytdlp.json, with the field names of yt-dlp's info json)
 * into the clean title, artists, album and year of a song. It is the single source of every
 * cleaning rule and the only source of the title and artists.
 */

type Json = Record<string, unknown>

export interface ParsedTrack {
	/** Clean title, keeps a normalized "(feat. X)" group. Used for the title tag and the file name. */
	title: string
	/** The title without the "(feat. X)" group; what is sent to metadata providers. */
	searchTitle: string
	/** All artists, featured ones included. */
	artists: string[]
	/** All artists joined with ", " (the artist tag). */
	artist: string
	/** The first artist. */
	albumArtist: string
	album?: string
	/** 4 digits: yt-dlp's release_year, else the upload year (last resort). */
	year?: string
	/** A removed "Remastered YYYY" / "Explicit" / "Clean" group; only used for collision hints. */
	versionTag?: string
	/** "release" for a Topic release (structured yt-dlp data), "video" for a plain music video. */
	kind: "release" | "video"
}

export interface CleanedTitle {
	title: string
	searchTitle: string
	versionTag?: string
	/** Artists found in `feat./ft./featuring` parts. */
	featured: string[]
}

/** Words that make a bracket group video noise rather than part of the song title. */
const VIDEO_WORDS = new Set([
	"official", "music", "video", "audio", "lyrics", "hd", "4k",
	"remaster", "remastered", "explicit", "clean",
])
const VERSION_TAG = /\bremaster(?:ed)?\s+\d{4}\b|\bexplicit\b|\bclean\b/i
const FEAT_WORD = String.raw`(?:feat\.?|ft\.?|featuring)`
const FEAT_GROUP = new RegExp(`^${FEAT_WORD}\\s+(.+)$`, "i")
const FEAT_TRAILING = new RegExp(`^(.*?)\\s+${FEAT_WORD}\\s+(.+)$`, "i")
const FEAT_SPLIT = new RegExp(`\\s+${FEAT_WORD}\\s+`, "i")

/** Returns the trimmed value if it is a non-empty string, otherwise undefined. */
const str = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined)

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim()

/** Adds names to a list, skipping empty ones and case-insensitive duplicates. */
function mergeArtists(...lists: string[][]): string[] {
	const seen = new Set<string>()
	const out: string[] = []
	for (const name of lists.flat()) {
		const key = name.toLowerCase()
		if (name && !seen.has(key)) {
			seen.add(key)
			out.push(name)
		}
	}
	return out
}

/**
 * Splits an artist string on `,` `，` (fullwidth) `;` and on `feat./ft./featuring`. It never splits
 * on `&`, because it appears inside real names.
 */
export function splitArtists(value: string): string[] {
	return mergeArtists(value.split(new RegExp(`[,，;]|${FEAT_SPLIT.source}`, "i")).map((s) => s.trim()))
}

/** Removes the view and like counts the player bar appends to the author. */
export function stripStats(author: string): string {
	return author.replace(/\s*,\s*[\d.]+\s*[KMB]?\s+(?:views?|likes?|subscribers?)\b.*$/i, "").trim()
}

/** Cleans a channel name: removes `- Topic`, `VEVO`, `Official` and `Officiel`. */
export function cleanChannel(channel: string): string {
	return collapse(
		channel
			.replace(/\s*-\s*Topic$/i, "")
			.replace(/VEVO$/i, "")
			.replace(/\bOffici(?:al|el)\b/gi, ""),
	)
}

/** Cuts a `" | event"` suffix (ASCII or fullwidth bar). */
const cutPipe = (text: string): string => text.split(/\s+[|｜]\s+/)[0]

/** Splits `Artist - Title` at the first " - ". */
function splitPrefix(text: string): { prefix: string; rest: string } | undefined {
	const index = text.indexOf(" - ")
	if (index < 0) return undefined
	const prefix = text.slice(0, index).trim()
	const rest = text.slice(index + 3).trim()
	return prefix && rest ? { prefix, rest } : undefined
}

/** True if a bracket group holds only video words (and years), at least one video word. */
function isVideoNoise(inner: string): boolean {
	const tokens = inner.toLowerCase().split(/[\s,&/+-]+/).filter(Boolean)
	return tokens.length > 0 && tokens.some((t) => VIDEO_WORDS.has(t)) &&
		tokens.every((t) => VIDEO_WORDS.has(t) || /^\d{4}$/.test(t))
}

/**
 * Cleans a video title: cuts a `" | event"` suffix, drops bracket groups made only of video words,
 * and normalizes `feat./ft./featuring X` to a single `(feat. X)` group at the end. Meaningful groups
 * such as `(Acoustic)` or `(Director's Cut)` stay. If nothing is left, the original text is kept.
 */
export function cleanTitle(raw: string): CleanedTitle {
	const featured: string[] = []
	let versionTag: string | undefined

	let text = cutPipe(raw).replace(/\(([^()]*)\)|\[([^[\]]*)\]/g, (whole, round?: string, square?: string) => {
		const inner = (round ?? square ?? "").trim()
		const feat = inner.match(FEAT_GROUP)
		if (feat) {
			featured.push(...splitArtists(feat[1]))
			return " "
		}
		if (isVideoNoise(inner)) {
			const tag = inner.match(VERSION_TAG)?.[0]
			if (tag && !versionTag) versionTag = tag[0].toUpperCase() + tag.slice(1)
			return " "
		}
		return whole
	})
	text = collapse(text)

	const trailing = text.match(FEAT_TRAILING)
	if (trailing) {
		text = collapse(trailing[1])
		featured.push(...splitArtists(trailing[2]))
	}

	if (!text) {
		const original = collapse(raw)
		return { title: original, searchTitle: original, featured: [] }
	}
	const unique = mergeArtists(featured)
	return { title: withFeat(text, unique), searchTitle: text, versionTag, featured: unique }
}

/** Appends the normalized `(feat. X, Y)` group when there are featured artists. */
const withFeat = (base: string, featured: string[]): string =>
	featured.length ? `${base} (feat. ${featured.join(", ")})` : base

/** Removes a trailing `(feat. X)` / `[ft. X]` group; keeps the text if nothing else would be left. */
const withoutFeatGroup = (title: string): string =>
	title.replace(new RegExp(String.raw`\s*[(\[]\s*${FEAT_WORD}\s+[^)\]]*[)\]]\s*$`, "i"), "").trim() || title

/** Year from yt-dlp's release_year, else (last resort) the upload year. Never the extension's. */
function pickYear(info: Json): string | undefined {
	const candidates = [String(info.release_year ?? ""), str(info.upload_date)?.slice(0, 4) ?? ""]
	return candidates.find((y) => /^\d{4}$/.test(y))
}

/** Parses the extension's data.json and yt-dlp's info json (either may be empty) into a clean track. */
export function parseTrack(data: Json, info: Json): ParsedTrack {
	const year = pickYear(info)
	const album = str(info.album)

	const finish = (title: string, searchTitle: string, artists: string[], kind: ParsedTrack["kind"], versionTag?: string): ParsedTrack => ({
		title, searchTitle, artists, artist: artists.join(", "), albumArtist: artists[0] ?? "",
		album, year, versionTag, kind,
	})

	// Topic release: structured data, trust it. The extension's artist/album/year can be stale.
	const track = str(info.track)
	if (track) {
		const listed = Array.isArray(info.artists) ? info.artists.flatMap((a) => (str(a) ? splitArtists(str(a)!) : [])) : []
		const artists = listed.length
			? mergeArtists(listed)
			: splitArtists(str(info.artist) ?? cleanChannel(str(info.channel) ?? str(info.uploader) ?? ""))
		return finish(track, withoutFeatGroup(track), artists, "release")
	}

	// Plain music video: the artist is the "Artist - " prefix of the video title.
	const videoTitle = cutPipe(str(info.title) ?? str(data.title) ?? "")
	const prefixed = splitPrefix(videoTitle)
	let artists: string[]
	if (prefixed) {
		artists = splitArtists(prefixed.prefix)
	} else {
		artists = splitArtists(stripStats(str(data.author) ?? ""))
		if (!artists.length) artists = splitArtists(cleanChannel(str(info.channel) ?? str(info.uploader) ?? ""))
	}

	// The player-bar title is preferred, but its "Artist - " prefix goes when it names a known artist.
	let source = cutPipe(str(data.title) ?? prefixed?.rest ?? videoTitle)
	const own = splitPrefix(source)
	if (own) {
		const known = new Set(artists.map((a) => a.toLowerCase()))
		if (splitArtists(own.prefix).every((a) => known.has(a.toLowerCase()))) source = own.rest
	}

	// The player-bar title can lack the "(feat. X)" the video title has, so featured artists come from both.
	const cleaned = cleanTitle(source)
	const featured = mergeArtists(cleaned.featured, cleanTitle(prefixed?.rest ?? videoTitle).featured)
	return finish(withFeat(cleaned.searchTitle, featured), cleaned.searchTitle, mergeArtists(artists, featured), "video", cleaned.versionTag)
}
