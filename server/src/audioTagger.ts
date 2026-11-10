import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import { parseTrack } from "./trackInfo.js";
import { readJson } from "./jsonFile.js";
import { isValidVideoId } from "./validation.js";
import { downloadCover } from "./coverDownload.js";
import { resolveMetadata } from "./metadataResolver.js";
import type { MetadataProvider, TrackQuery } from "./metadataProviders/types.js";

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

/** The audio's own duration in seconds (ffprobe), or undefined if it cannot be read. */
async function probeDuration(file: string): Promise<number | undefined> {
	try {
		const { stdout } = await execFileAsync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file])
		const seconds = Number(stdout.trim())
		return seconds > 0 ? seconds : undefined
	} catch {
		return undefined
	}
}

/**
 * Tags metadata/<videoId>/<videoId>.mp3 with ffmpeg (the audio is copied untouched):
 * title and artists from `parseTrack`, everything else (album, year, track/disc numbers, genre, ISRC,
 * lyrics, cover) from the metadata providers, falling back to the parser's own values. It also writes
 * `YOUTUBE_ID` and the source URL, the timed lyrics to `<videoId>.lrc`, and `resolved.json`.
 *
 * Tagging counts as done only if ffmpeg succeeds and ffprobe then shows `YOUTUBE_ID` equal to the
 * id. On success it returns true. On failure it logs, writes `tagError.txt` and returns false,
 * leaving the mp3 untouched; never rejects. A failing provider, cover or `.lrc` never fails tagging.
 * `providers` replaces the configured provider chain (used by tests).
 */
export async function tagMp3(folder: string, videoId: string, providers?: MetadataProvider[]): Promise<boolean> {
	const input = path.join(folder, `${videoId}.mp3`)
	const output = path.join(folder, `tagging-${videoId}.mp3`)
	try {
		const files = await fsp.readdir(folder)
		if (!files.includes(`${videoId}.mp3`)) throw new Error(`${videoId}.mp3 not found`)
		const infoFile = files.find((f) => f.endsWith(".info.json"))
		const data = await readJson(path.join(folder, "data.json"))
		const info = infoFile ? await readJson(path.join(folder, infoFile)) : {}
		const track = parseTrack(data, info)

		// Duration from the file itself, else from YouTube; never from a provider
		const youtubeDuration = typeof info.duration === "number" && info.duration > 0 ? info.duration : undefined
		const query: TrackQuery = {
			videoId,
			title: track.searchTitle,
			artist: track.artists[0],
			album: track.kind === "release" ? track.album : undefined,
			durationSec: (await probeDuration(input)) ?? youtubeDuration,
			kind: track.kind,
			baseline: { album: track.album, year: track.year },
		}
		const { metadata: found, sources, coverUrls } = await resolveMetadata(query, providers)

		// The parser's values are the fallback when no provider matched (or none is enabled)
		const album = found.album ?? track.album
		const albumArtist = found.albumArtist ?? track.albumArtist
		const year = found.year ?? track.year

		// Cover: the first provider cover that downloads, then the thumbnails (extension's, then yt-dlp's)
		let cover: string | undefined
		for (const url of coverUrls) {
			const file = path.join(folder, "cover-provider.jpg")
			if (await downloadCover(url, file)) {
				cover = file
				break
			}
		}
		if (!cover) {
			const thumbnail = ["thumbnail.jpg", `${videoId}.jpg`].find((f) => files.includes(f))
			if (thumbnail) cover = path.join(folder, thumbnail)
		}

		const args = ["-loglevel", "error", "-y", "-i", input]
		if (cover) args.push("-i", cover)
		args.push("-map", "0:a")
		if (cover) {
			// Re-encode the cover (needed for the square crop); the audio is copied as is
			args.push("-map", "1:v", "-c:v", "mjpeg", "-vf", "crop='min(iw,ih)':'min(iw,ih)'",
				"-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)")
		}
		args.push("-c:a", "copy", "-id3v2_version", "3")
		const trackTag = found.trackNumber
			? (found.trackTotal ? `${found.trackNumber}/${found.trackTotal}` : String(found.trackNumber))
			: undefined
		const tags: Record<string, string | undefined> = {
			title: track.title, artist: track.artist, album, album_artist: albumArtist, date: year,
			track: trackTag, disc: found.discNumber ? String(found.discNumber) : undefined,
			genre: found.genres?.join("; "), isrc: found.isrc, lyrics: found.lyrics,
			"MusicBrainz Recording Id": found.ids?.musicbrainzRecording,
			"MusicBrainz Release Id": found.ids?.musicbrainzRelease,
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

		// Timed lyrics go next to the mp3 (UTF-8, no BOM, as returned); they never block tagging
		let hasLrc = false
		if (found.syncedLyrics) {
			try {
				await fsp.writeFile(path.join(folder, `${videoId}.lrc`), found.syncedLyrics, "utf8")
				hasLrc = true
			} catch (error) {
				console.log(`error writing ${videoId}.lrc: ${String(error).substring(0, 200)}`)
			}
		}

		// The audit trail, also read by moveMusics (it is written last: it marks the song as finished)
		const resolved = {
			videoId, title: track.title, artists: track.artists, artist: track.artist, albumArtist,
			album, year, versionTag: track.versionTag,
			trackNumber: found.trackNumber, trackTotal: found.trackTotal, discNumber: found.discNumber,
			genres: found.genres, isrc: found.isrc, ids: found.ids,
			hasLyrics: !!found.lyrics, hasLrc, sources,
		}
		await fsp.writeFile(path.join(folder, "resolved.json"), JSON.stringify(resolved, null, 4))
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
