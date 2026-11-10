import { execFileSync } from "child_process";
import path from "path";
import fs from "fs";

/** Reads and parses a JSON file, returning an empty object if it is missing or invalid. */
function readJson(file: string): Record<string, unknown> {
	try {
		return JSON.parse(fs.readFileSync(file).toString())
	} catch {
		return {}
	}
}

/** Returns the value if it is a non-empty string, otherwise undefined. */
const nonEmpty = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined)

/**
 * Writes ID3 tags (title, artist, album, year, source url) and the square cover into every
 * mp3 in `folder` with ffmpeg. Values come from the extension's data.json, falling
 * back to yt-dlp's info json (track/artist/album, then channel and upload year). The audio is
 * copied untouched. Failures are logged and leave the untagged mp3 in place.
 */
export function tagMp3(folder: string, videoId: string): void {
	const files = fs.readdirSync(folder)
	const infoFile = files.find((f) => f.endsWith(".info.json"))
	const data = readJson(path.join(folder, "data.json"))
	const info = infoFile ? readJson(path.join(folder, infoFile)) : {}

	const title = nonEmpty(data.title) ?? nonEmpty(info.track) ?? nonEmpty(info.title)
	const artist = nonEmpty(data.author) ?? nonEmpty(info.artist) ?? nonEmpty(info.channel)
	const album = nonEmpty(data.album) ?? nonEmpty(info.album)
	const yearCandidates = [data.year, info.release_year, nonEmpty(info.upload_date)?.slice(0, 4)]
	const year = yearCandidates.map((y) => String(y ?? "")).find((y) => /^\d{4}$/.test(y))

	const cover = path.join(folder, "thumbnail.jpg")
	const hasCover = fs.existsSync(cover)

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
			title, artist, album, album_artist: artist, date: year,
			comment: `https://music.youtube.com/watch?v=${videoId}`,
		}
		for (const [key, value] of Object.entries(tags)) {
			if (value) args.push("-metadata", `${key}=${value}`)
		}
		args.push(output)

		try {
			execFileSync("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] })
			fs.renameSync(output, input)
			console.log(`Tagged ${file}`)
		} catch (error) {
			console.log(`error tagging ${file}: ${String(error).substring(0, 200)}`)
			fs.rmSync(output, { force: true })
		}
	}
}
