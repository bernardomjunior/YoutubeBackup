import path from "path";
import fsp from "fs/promises";

/** One song that was moved to the music folder. */
export interface IndexEntry {
	videoId: string
	/** File name inside the music folder, with the extension (`Stay.mp3`). */
	fileName: string
	title: string
	/** First artist; used for collision names. */
	artist?: string
	/** `album`, `year` and `versionTag` are only used to pick a collision hint. */
	album?: string
	year?: string
	versionTag?: string
	/** True when a `<same base name>.lrc` sits next to the mp3. */
	hasLrc?: boolean
}

const optionalString = (x: unknown): string | undefined => (typeof x === "string" && x ? x : undefined)

/** Keeps only well-formed entries from parsed JSON. */
function toEntries(value: unknown): IndexEntry[] {
	if (!Array.isArray(value)) return []
	const entries: IndexEntry[] = []
	for (const item of value) {
		if (!item || typeof item !== "object") continue
		const e = item as Record<string, unknown>
		if (typeof e.videoId !== "string" || typeof e.fileName !== "string" || typeof e.title !== "string") continue
		entries.push({
			videoId: e.videoId,
			fileName: e.fileName,
			title: e.title,
			artist: optionalString(e.artist),
			album: optionalString(e.album),
			year: optionalString(e.year),
			versionTag: optionalString(e.versionTag),
			hasLrc: e.hasLrc === true,
		})
	}
	return entries
}

/**
 * Reads the index and keeps only the entries whose file still exists in `musicDir` (a file that
 * was deleted by hand is forgotten, and dropped on the next write). A missing or broken index
 * is an empty one.
 */
export async function readIndex(indexFile: string, musicDir: string): Promise<IndexEntry[]> {
	let entries: IndexEntry[]
	try {
		entries = toEntries(JSON.parse(await fsp.readFile(indexFile, "utf8")))
	} catch {
		return []
	}
	const alive: IndexEntry[] = []
	for (const entry of entries) {
		const exists = await fsp.access(path.join(musicDir, entry.fileName)).then(() => true, () => false)
		if (exists) alive.push(entry)
	}
	return alive
}

/**
 * Writes the index atomically (temp file, then rename), because `node dist/downloader.js` can run
 * next to the server and the in-process queue does not protect against that.
 */
export async function writeIndex(indexFile: string, entries: IndexEntry[]): Promise<void> {
	const temp = `${indexFile}.${process.pid}.tmp`
	await fsp.writeFile(temp, JSON.stringify(entries, null, 2))
	await fsp.rename(temp, indexFile)
}
