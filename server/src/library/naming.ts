import type { IndexEntry } from "./musicIndex.js"

const ILLEGAL = /[/\\:*?"<>|\u0000-\u001f\u007f]/g
const MAX_TITLE = 100 // characters of the title part; the suffixes are not counted
const MAX_PART = 30 // characters of the artist and of the hint
const MAX_BYTES = 250 // whole name in UTF-8 (the filesystem limit is 255, ".mp3" takes 4)

/** Removes illegal characters, collapses spaces, strips leading dots and trailing spaces/dots. */
function sanitize(text: string): string {
	return text.normalize("NFC").replace(ILLEGAL, "").replace(/\s+/g, " ").replace(/^[.\s]+/, "").replace(/[\s.]+$/, "")
}

// Device names Windows refuses as a file name, alone or before a dot ("CON.mp3", "Nul.Live.mp3").
// Avoided on every system, so the music folder can be copied to Windows.
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i

/** Adds `_` after a reserved device name at the start of the name: "Con" becomes "Con_". */
function avoidReserved(name: string): string {
	const dot = name.indexOf(".")
	const head = (dot < 0 ? name : name.slice(0, dot)).trimEnd()
	return RESERVED.test(head) ? head + "_" + (dot < 0 ? "" : name.slice(dot)) : name
}

/** A ` (text)` suffix with the sanitized text capped at 30 characters, or "" if nothing is left. */
function part(text: string | undefined): string {
	const clean = text ? Array.from(sanitize(text)).slice(0, MAX_PART).join("").trim() : ""
	return clean ? ` (${clean})` : ""
}

/**
 * Builds a file name (without extension) from the title. The title part is limited to 100
 * characters (cut to 98 plus `..`); the optional ` (artist)`, ` (hint)` and ` (counter)` suffixes are
 * not counted in that limit. If the whole name goes over 250 bytes, the title is cut further.
 */
export function fitName(title: string, artist?: string, hint?: string, counter?: number): string {
	const chars = Array.from(sanitize(title) || "Unknown title")
	const suffix = part(artist) + part(hint) + (counter && counter > 1 ? ` (${counter})` : "")

	let keep = chars.length > MAX_TITLE ? MAX_TITLE - 2 : chars.length
	const build = () => chars.slice(0, keep).join("").trimEnd() + (keep < chars.length ? ".." : "") + suffix
	let name = build()
	while (Buffer.byteLength(name) > MAX_BYTES && keep > 1) {
		keep--
		name = build()
	}
	return avoidReserved(name)
}

/** Names are compared in lowercase after NFC normalization. */
const key = (name: string): string => name.normalize("NFC").toLowerCase()

/** The new song to place in the music folder. */
export interface NewSong {
	videoId: string
	title: string
	/** First artist. */
	artist?: string
	album?: string
	year?: string
	versionTag?: string
}

export type MovePlan =
	| { action: "skip-duplicate" }
	| {
		action: "move"
		/** Final file name of the new mp3, with the extension. */
		fileName: string
		/** An existing song that must be renamed first (its `.lrc` follows it). */
		rename?: { entry: IndexEntry; to: string }
	}

/** The first of version tag, album and year that is known for both songs and different. */
function pickHint(song: NewSong, other: IndexEntry): { mine: string; theirs: string } | undefined {
	for (const field of ["versionTag", "album", "year"] as const) {
		const mine = song[field]
		const theirs = other[field]
		if (mine && theirs && key(mine) !== key(theirs)) return { mine, theirs }
	}
	return undefined
}

/**
 * Decides the final name of a new song. The artist is added only when a collision is detected.
 * Pure: it receives the index (entries whose file exists) and the names in the music folder.
 *
 * - same video id already in the library: skip-duplicate;
 * - the title is free: `<title>.mp3`;
 * - another song has the title: both get the artist; if the artists are the same or unknown, both get
 *   a hint (version marker, album, year); if no hint differs, the new one gets a counter.
 */
export function planMove(song: NewSong, index: IndexEntry[], folderNames: string[]): MovePlan {
	if (index.some((e) => e.videoId === song.videoId)) return { action: "skip-duplicate" }

	const taken = new Set(folderNames.filter((n) => n.toLowerCase().endsWith(".mp3")).map(key))
	const free = (name: string) => !taken.has(key(`${name}.mp3`))
	const move = (name: string, rename?: { entry: IndexEntry; to: string }): MovePlan =>
		({ action: "move", fileName: `${name}.mp3`, rename })
	const renameTo = (entry: IndexEntry, name: string) => ({ entry, to: `${name}.mp3` })

	const plain = fitName(song.title)
	const siblings = index.filter((e) => key(fitName(e.title)) === key(plain))
	const plainOwner = siblings.find((e) => key(e.fileName) === key(`${plain}.mp3`))
	if (!siblings.length && free(plain)) return move(plain)

	const artist = song.artist
	const sameArtist = (e: IndexEntry) => !!artist && !!e.artist && key(e.artist) === key(artist)

	// The song holding the plain name has a known, different artist: both get their artist.
	if (plainOwner && artist && plainOwner.artist && !sameArtist(plainOwner)) {
		const oldName = fitName(song.title, plainOwner.artist)
		const newName = fitName(song.title, artist)
		if (key(oldName) !== key(newName) && free(oldName) && free(newName)) {
			return move(newName, renameTo(plainOwner, oldName))
		}
	}
	// The plain name was split earlier (or belongs to a file put there by hand): never reuse it.
	if (!plainOwner && artist) {
		const name = fitName(song.title, artist)
		if (free(name)) return move(name)
	}

	// Same artist, or an unknown one: a hint tells the songs apart.
	const rival = plainOwner ?? siblings.find(sameArtist) ?? siblings[0]
	const hint = rival && pickHint(song, rival)
	if (rival && hint) {
		const newName = fitName(song.title, artist, hint.mine)
		if (key(rival.fileName) === key(`${plain}.mp3`)) {
			const oldName = fitName(song.title, rival.artist, hint.theirs)
			if (key(oldName) !== key(newName) && free(oldName) && free(newName)) {
				return move(newName, renameTo(rival, oldName))
			}
		} else if (free(newName)) {
			return move(newName)
		}
	}

	// Nothing tells them apart: the existing file keeps its name and the new one gets a counter.
	for (let counter = 2; ; counter++) {
		const name = fitName(song.title, artist, undefined, counter)
		if (free(name)) return move(name)
	}
}
