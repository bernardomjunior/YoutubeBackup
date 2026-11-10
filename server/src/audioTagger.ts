import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import { parseTrack } from "./trackInfo.js";
import { readJson } from "./jsonFile.js";
import { isValidVideoId } from "./validation.js";

const execFileAsync = promisify(execFile)

/** Reads the file's tags with ffprobe (`format_tags`). Rejects if ffprobe fails. */
export async function readTags(file: string): Promise<Record<string, string>> {
	const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format_tags", "-of", "json", file])
	const tags = JSON.parse(stdout)?.format?.tags
	return tags && typeof tags === "object" ? tags : {}
}

/** Looks a tag up ignoring the case of its key (ffprobe's casing depends on the frame type). */
function tagValue(tags: Record<string, string>, key: string): string | undefined {
	const found = Object.keys(tags).find((k) => k.toLowerCase() === key.toLowerCase())
	return found === undefined ? undefined : String(tags[found])
}

/**
 * Reads the YouTube video id back from a music file: the `YOUTUBE_ID` tag first, then the `v=` of
 * the `comment` URL. Returns undefined if neither holds a valid id or the file cannot be read.
 */
export async function getVideoId(file: string): Promise<string | undefined> {
	try {
		const tags = await readTags(file)
		const fromComment = tagValue(tags, "comment")?.match(/[?&]v=([^&\s]+)/)?.[1]
		return [tagValue(tags, "YOUTUBE_ID"), fromComment].find(isValidVideoId)
	} catch {
		return undefined
	}
}

/**
 * Writes ID3 tags (title, artist, album, year, YOUTUBE_ID, source url) and the square cover into
 * metadata/<videoId>/<videoId>.mp3 with ffmpeg. Values come from `parseTrack` (yt-dlp's info json
 * first, the extension's data.json only for plain videos). The audio is copied untouched.
 *
 * Tagging counts as done only if ffmpeg succeeds and ffprobe then shows `YOUTUBE_ID` equal to the
 * id. On success it writes `resolved.json` (the final values) and returns true. On failure it logs,
 * writes `tagError.txt` and returns false, leaving the mp3 untouched; never rejects.
 */
export async function tagMp3(folder: string, videoId: string): Promise<boolean> {
	const input = path.join(folder, `${videoId}.mp3`)
	const output = path.join(folder, `tagging-${videoId}.mp3`)
	try {
		const files = await fsp.readdir(folder)
		if (!files.includes(`${videoId}.mp3`)) throw new Error(`${videoId}.mp3 not found`)
		const infoFile = files.find((f) => f.endsWith(".info.json"))
		const data = await readJson(path.join(folder, "data.json"))
		const info = infoFile ? await readJson(path.join(folder, infoFile)) : {}
		const track = parseTrack(data, info)

		// The extension's thumbnail first, then the one yt-dlp downloaded
		const coverName = ["thumbnail.jpg", `${videoId}.jpg`].find((f) => files.includes(f))
		const cover = coverName && path.join(folder, coverName)

		const args = ["-loglevel", "error", "-y", "-i", input]
		if (cover) args.push("-i", cover)
		args.push("-map", "0:a")
		if (cover) {
			// Re-encode the cover (needed for the square crop); the audio is copied as is
			args.push("-map", "1:v", "-c:v", "mjpeg", "-vf", "crop='min(iw,ih)':'min(iw,ih)'",
				"-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)")
		}
		args.push("-c:a", "copy", "-id3v2_version", "3")
		const tags: Record<string, string | undefined> = {
			title: track.title, artist: track.artist, album: track.album,
			album_artist: track.albumArtist, date: track.year,
			YOUTUBE_ID: videoId,
			comment: `https://music.youtube.com/watch?v=${videoId}`,
		}
		for (const [key, value] of Object.entries(tags)) {
			if (value) args.push("-metadata", `${key}=${value}`)
		}
		args.push(output)

		await execFileAsync("ffmpeg", args)
		const written = tagValue(await readTags(output), "YOUTUBE_ID")
		if (written !== videoId) throw new Error(`YOUTUBE_ID check failed (found ${written ?? "nothing"})`)
		await fsp.rename(output, input)

		const { kind: _kind, searchTitle: _searchTitle, ...resolved } = track
		await fsp.writeFile(path.join(folder, "resolved.json"), JSON.stringify({ videoId, ...resolved }, null, 4))
		console.log(`Tagged ${videoId}`)
		return true
	} catch (error) {
		console.log(`error tagging ${videoId}: ${String(error).substring(0, 200)}`)
		await fsp.rm(output, { force: true }).catch(() => { })
		const report = `${new Date().toISOString()}\n${String(error)}\n`
		await fsp.writeFile(path.join(folder, "tagError.txt"), report).catch((err) => console.log(err))
		return false
	}
}
