import { execFile } from "child_process";
import { promisify } from "util";
import fsp from "fs/promises";
import { ffmpegPath, ffprobePath } from "../core/paths.js";
import { isValidVideoId } from "../core/validation.js";
import type { TrackFile } from "../pipeline/jobFiles.js";

const execFileAsync = promisify(execFile)

/** Reads the file's tags with ffprobe (`format_tags`). Rejects if ffprobe fails. */
export async function readTags(file: string): Promise<Record<string, string>> {
	const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "format_tags", "-of", "json", file])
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

/** The audio's own duration in seconds (ffprobe), or undefined if it cannot be read. */
export async function probeDuration(file: string): Promise<number | undefined> {
	try {
		const { stdout } = await execFileAsync(ffprobePath, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file])
		const seconds = Number(stdout.trim())
		return seconds > 0 ? seconds : undefined
	} catch {
		return undefined
	}
}

/**
 * Writes `output`: the audio of `input` copied untouched, with the tags of `track`, `YOUTUBE_ID`,
 * the source URL and, when `cover` is given, that image cropped to a square. Local work only
 * (ffmpeg, then ffprobe): it looks nothing up.
 *
 * It counts as done only if ffmpeg succeeds and ffprobe then shows `YOUTUBE_ID` equal to the id.
 * Otherwise it rejects and `output` is removed; `input` is never changed.
 */
export async function writeTaggedCopy(input: string, output: string, track: TrackFile, cover?: string): Promise<void> {
	const args = ["-loglevel", "error", "-y", "-i", input]
	if (cover) args.push("-i", cover)
	args.push("-map", "0:a")
	if (cover) {
		// Re-encode the cover (needed for the square crop); the audio is copied as is
		args.push("-map", "1:v", "-c:v", "mjpeg", "-vf", "crop='min(iw,ih)':'min(iw,ih)'",
			"-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)")
	}
	args.push("-c:a", "copy", "-id3v2_version", "3")
	const trackTag = track.trackNumber
		? (track.trackTotal ? `${track.trackNumber}/${track.trackTotal}` : String(track.trackNumber))
		: undefined
	const tags: Record<string, string | undefined> = {
		title: track.title, artist: track.artist, album: track.album, album_artist: track.albumArtist, date: track.year,
		track: trackTag, disc: track.discNumber ? String(track.discNumber) : undefined,
		genre: track.genres?.join("; "), isrc: track.isrc, lyrics: track.lyrics,
		"MusicBrainz Recording Id": track.ids?.musicbrainzRecording,
		"MusicBrainz Release Id": track.ids?.musicbrainzRelease,
		YOUTUBE_ID: track.videoId,
		comment: `https://music.youtube.com/watch?v=${track.videoId}`,
	}
	for (const [key, value] of Object.entries(tags)) {
		if (value) args.push("-metadata", `${key}=${value}`)
	}
	args.push(output)

	try {
		await execFileAsync(ffmpegPath, args)
		const written = tagValue(await readTags(output), "YOUTUBE_ID")
		if (written !== track.videoId) throw new Error(`YOUTUBE_ID check failed (found ${written ?? "nothing"})`)
	} catch (error) {
		await fsp.rm(output, { force: true }).catch(() => { })
		throw error
	}
}
