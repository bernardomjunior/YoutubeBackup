import path from "path";
import fsp from "fs/promises";
import { fileURLToPath } from "url";
import { tagMp3 } from "./audioTagger.js"
import { metadataDir } from "./paths.js"
import { isAllowedThumbnail, isValidVideoId } from "./validation.js"
import { downloadAudio } from "./ytdlp.js"
import { isInLibrary, moveMusics } from "./musicLibrary.js"
import { retryBackupList, saveBackup } from "./backupList.js"
import { enqueue } from "./queue.js"

/**
 * Returns the value truncated to 500 characters if it is a string, otherwise undefined.
 * Used to sanitize free-text fields received from the extension.
 */
const str = (x: unknown): string | undefined => (typeof x === "string" ? x.slice(0, 500) : undefined)

/**
 * Saves a song's metadata (data.json and thumbnail) in metadata/<videoId>/ and starts the
 * audio download. Does nothing if the id is invalid or the folder already exists
 * (the song was already handled).
 */
export async function downloadAndSaveMetadata(
	v: unknown,
	thumbnail: unknown,
	title: unknown,
	author: unknown,
	album: unknown,
	year: unknown,
): Promise<void> {
	if (!isValidVideoId(v)) return
	const informations = {
		thumbnail: typeof thumbnail === "string" ? thumbnail : undefined,
		title: str(title),
		author: str(author),
		album: str(album),
		year: str(year),
	}
	const folder = path.join(metadataDir, v)
	try {
		// Non-recursive mkdir fails with EEXIST if the song was already handled, which also
		// avoids a race between the existence check and the creation
		await fsp.mkdir(folder)
	} catch (error) {
		// EEXIST is the normal "already handled" case; anything else is logged, never thrown
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
			console.log(`error creating folder for ${v}: ${String(error).substring(0, 200)}`)
		}
		return
	}
	try {
		await fsp.writeFile(path.join(folder, "data.json"), JSON.stringify(informations, null, 4))
		// Wait for the cover so it can be embedded into the mp3 after the audio download
		if (isAllowedThumbnail(informations.thumbnail)) await downloadImage(informations.thumbnail, path.join(folder, "thumbnail.jpg"))
	} catch (error) {
		// Not fatal: the download can still run, it just lacks the extension's metadata/cover
		console.log(`error saving metadata for ${v}: ${String(error).substring(0, 200)}`)
	}
	// Queued so downloads run one at a time; not awaited so the HTTP request is not held up
	enqueue(() => download(v)).catch((error) => console.log(`error downloading ${v}: ${String(error).substring(0, 200)}`))
}

/**
 * Downloads an image over https and writes it to `file`. Gives up after 15s in total,
 * ignores non-2xx responses, and only logs errors (never throws). The returned promise
 * always resolves, once the file is written or the attempt has failed.
 */
async function downloadImage(url: string, file: string): Promise<void> {
	try {
		const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
		if (!response.ok) return
		await fsp.writeFile(file, Buffer.from(await response.arrayBuffer()))
	} catch (error) {
		console.log(`error downloading image: ${String(error).substring(0, 200)}`)
	}
}

/**
 * Downloads a video's audio as mp3 with yt-dlp, tags it, then moves finished mp3 files to the
 * music folder. Failed ids are saved to the backup list so they can be retried later.
 * Returns true if yt-dlp succeeded (this includes songs that were already downloaded). A song
 * already in the library returns true at once: no yt-dlp run and nothing changes. A tagging
 * failure leaves the mp3 in its folder with tagError.txt and is not retried (the download itself
 * succeeded).
 */
export async function download(v: unknown): Promise<boolean> {
	if (!isValidVideoId(v)) return false
	if (await isInLibrary(v)) return true

	const isSuccess = await downloadAudio(v)
	if (!isSuccess) {
		await saveBackup(v)
	} else {
		// Tag before moving so the music folder only ever receives finished files
		await tagMp3(path.join(metadataDir, v), v)
	}
	await moveMusics()
	return isSuccess
}

/**
 * Retries every video id in the retry list (see retryBackupList). Queued behind any download
 * in progress; the downloads it triggers run inside this one queue slot, so they are not
 * queued again (that would wait on itself).
 */
export function downloadBackupList(): Promise<void> {
	return enqueue(() => retryBackupList(download)).catch((error) => console.log(`error retrying backups: ${String(error).substring(0, 200)}`))
}

// When run directly (node dist/downloader.js): move finished songs and retry the failed ones
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		await moveMusics()
		await downloadBackupList()
	} catch (error) {
		console.log(`error running downloader: ${String(error).substring(0, 200)}`)
	}
}
