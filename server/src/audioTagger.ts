import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import { parseTrack } from "./trackInfo.js";

const execFileAsync = promisify(execFile)

/** Reads and parses a JSON file, returning an empty object if it is missing or invalid. */
async function readJson(file: string): Promise<Record<string, unknown>> {
	try {
		return JSON.parse(await fsp.readFile(file, "utf8"))
	} catch {
		return {}
	}
}

/** Returns true if the file exists. */
const exists = (file: string): Promise<boolean> => fsp.access(file).then(() => true, () => false)

/**
 * Writes ID3 tags (title, artist, album, year, source url) and the square cover into every
 * mp3 in `folder` with ffmpeg. Values come from `parseTrack` (yt-dlp's info json first, the
 * extension's data.json only for plain videos). The audio is copied untouched. Failures are logged and leave the untagged mp3 in place; never rejects.
 */
export async function tagMp3(folder: string, videoId: string): Promise<void> {
	try {
		const files = await fsp.readdir(folder)
		const infoFile = files.find((f) => f.endsWith(".info.json"))
		const data = await readJson(path.join(folder, "data.json"))
		const info = infoFile ? await readJson(path.join(folder, infoFile)) : {}

		const track = parseTrack(data, info)

		const cover = path.join(folder, "thumbnail.jpg")
		const hasCover = await exists(cover)

		for (const file of files.filter((f) => f.endsWith(".mp3"))) {
			const input = path.join(folder, file)
			const output = path.join(folder, `tagging-${file}`)
			const args = ["-loglevel", "error", "-y", "-i", input]
			if (hasCover) args.push("-i", cover)
			args.push("-map", "0:a")
			if (hasCover) {
				// Re-encode the cover (needed for the square crop); the audio is copied as is
				args.push("-map", "1:v", "-c:v", "mjpeg", "-vf", "crop='min(iw,ih)':'min(iw,ih)'",
					"-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)")
			}
			args.push("-c:a", "copy", "-id3v2_version", "3")
			const tags: Record<string, string | undefined> = {
				title: track.title, artist: track.artist, album: track.album,
				album_artist: track.albumArtist, date: track.year,
				comment: `https://music.youtube.com/watch?v=${videoId}`,
			}
			for (const [key, value] of Object.entries(tags)) {
				if (value) args.push("-metadata", `${key}=${value}`)
			}
			args.push(output)

			try {
				await execFileAsync("ffmpeg", args)
				await fsp.rename(output, input)
				console.log(`Tagged ${file}`)
			} catch (error) {
				console.log(`error tagging ${file}: ${String(error).substring(0, 200)}`)
				await fsp.rm(output, { force: true }).catch(() => { })
			}
		}
	} catch (error) {
		console.log(`error tagging ${videoId}: ${String(error).substring(0, 200)}`)
	}
}
