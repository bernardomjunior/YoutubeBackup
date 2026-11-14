import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import { ffmpegDir, ytDlpPath } from "../../core/paths.js"
import { readJson } from "../../core/jsonFile.js"
import type { DownloadProvider, SourceInfo } from "./types.js"

const execFileAsync = promisify(execFile)

/**
 * yt-dlp messages that mean trying again cannot help: the video is gone, or it is age-restricted
 * (it would need the cookies of a signed-in browser, which this server does not use).
 */
const GONE = /Private video|removed by the uploader|account associated with this video has been terminated|This video has been removed|Sign in to confirm your age/i

const text = (x: unknown): string | undefined => (typeof x === "string" && x ? x.slice(0, 1000) : undefined)
const positive = (x: unknown): number | undefined => (typeof x === "number" && x > 0 ? x : undefined)

/** Picks the neutral fields out of yt-dlp's info json (which has hundreds of others). */
export function toSourceInfo(info: Record<string, unknown>): SourceInfo {
	const artists = Array.isArray(info.artists) ? info.artists.map(text).filter((a): a is string => !!a) : []
	const source: SourceInfo = {
		title: text(info.title),
		channel: text(info.channel),
		uploader: text(info.uploader),
		artist: text(info.artist),
		artists: artists.length ? artists : undefined,
		album: text(info.album),
		track: text(info.track),
		release_year: positive(info.release_year),
		upload_date: text(info.upload_date),
		duration: positive(info.duration),
	}
	for (const key of Object.keys(source) as (keyof SourceInfo)[]) if (source[key] === undefined) delete source[key]
	return source
}

/**
 * Why yt-dlp failed, in a few lines: its own "ERROR:" lines when it printed any (the message of
 * the rejection starts with the whole command line, which says nothing), else the plain error.
 */
export function failureReason(error: unknown): string {
	const stderr = (error as { stderr?: unknown } | null)?.stderr
	const errors = typeof stderr === "string" ? stderr.split("\n").filter((line) => line.startsWith("ERROR:")) : []
	if (errors.length) return errors.join("\n").substring(0, 500)
	const killed = (error as { killed?: boolean } | null)?.killed ? "yt-dlp was stopped (timeout): " : ""
	return (killed + String(error)).substring(0, 500)
}

const exists = (file: string): Promise<boolean> => fsp.access(file).then(() => true, () => false)

/** yt-dlp's full info json, kept in the song's folder under the provider's name. */
export const INFO_FILE = "ytdlp.info.json"

/**
 * Downloads with yt-dlp: the best audio converted to mp3, the info json and the thumbnail as jpg,
 * written to `destDir` as `<id>.mp3`, `ytdlp.info.json` and `<id>.jpg`. yt-dlp exits with 0 on
 * success and non-zero on failure, which makes execFile reject.
 */
const ytdlp: DownloadProvider = {
	name: "ytdlp",
	isAvailable: () => true,
	async download(videoId, destDir, signal) {
		const args = [
			"-f", "ba/b",
			"-x",
			"--audio-format", "mp3",
			"--write-info-json",
			// Cover fallback for songs without the extension's thumbnail
			"--write-thumbnail", "--convert-thumbnails", "jpg",
			// One try per run: the download stage decides when to try again
			"--retries", "0", "--extractor-retries", "0",
			"-o", "%(id)s.%(ext)s",
			"-P", destDir,
			...(ffmpegDir ? ["--ffmpeg-location", ffmpegDir] : []),
			"--", `https://www.youtube.com/watch?v=${videoId}`,
		];
		try {
			await execFileAsync(ytDlpPath, args, { maxBuffer: 16 * 1024 * 1024, signal });
		} catch (error) {
			const reason = failureReason(error)
			return GONE.test(reason) ? { status: "unavailable", reason } : { status: "error", reason }
		}
		const thumbnail = path.join(destDir, `${videoId}.jpg`)
		const infoFile = path.join(destDir, INFO_FILE)
		await fsp.rename(path.join(destDir, `${videoId}.info.json`), infoFile).catch(() => { })
		return {
			status: "ok",
			audioFile: path.join(destDir, `${videoId}.mp3`),
			source: toSourceInfo(await readJson(infoFile)),
			thumbnailFile: (await exists(thumbnail)) ? thumbnail : undefined,
		}
	},
}

export default ytdlp
