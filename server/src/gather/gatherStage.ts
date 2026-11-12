import path from "path";
import fsp from "fs/promises";
import type { StageSettings } from "../core/config.js"
import type { MetadataProvider, TrackQuery } from "./providers/types.js"
import {
	AUDIO_FILE, COVER_FILE, EXTENSION_FILE, LRC_FILE, METADATA_DIR, SOURCE_THUMBNAIL_FILE, TAGS_FILE, findSourceFile, type TrackFile,
} from "../pipeline/jobFiles.js"
import type { Stage, StageOutcome } from "../pipeline/stageRunner.js"
import type { WorkDirs } from "../pipeline/workDirs.js"
import { readJson } from "../core/jsonFile.js"
import { resolveMetadata } from "./metadataResolver.js"
import { parseTrack } from "./trackInfo.js"

export interface GatherStageOptions extends StageSettings {
	dirs: WorkDirs
	/** Replaces the configured metadata provider chain (used by tests). */
	providers?: MetadataProvider[]
	/** The audio's duration in seconds, or undefined if it cannot be read. */
	probeDuration(file: string): Promise<number | undefined>
	/** Downloads a cover to `file`; resolves true only when the file was written. Never throws. */
	downloadCover(url: string, file: string): Promise<boolean>
}

/**
 * The gather stage: `downloaded/<id>/` in, `gathered/<id>/` out.
 *
 * It only reads what the download stage left (extension.json, the download provider's
 * `<provider>.json`, audio.mp3) and collects everything that can be known about the song: title
 * and artists from the parser, the rest from the metadata providers (the parser's values are the
 * fallback), the cover and the timed lyrics. It writes what each metadata provider answered to
 * `metadata/<provider>.json`, cover.jpg, lyrics.lrc and, last, tags.json, then delivers the folder
 * with a rename.
 * It never changes the audio and knows no other stage. A failing provider, cover or lyrics file
 * never fails the song.
 */
export function createGatherStage(options: GatherStageOptions): Stage {
	const { dirs } = options

	async function handle(videoId: string, folder: string): Promise<StageOutcome> {
		const files = await fsp.readdir(folder)
		if (!files.includes(AUDIO_FILE)) return { status: "giveUp", reason: `${AUDIO_FILE} not found` }
		const request = await readJson(path.join(folder, EXTENSION_FILE))
		const sourceFile = findSourceFile(files)
		const source = sourceFile ? await readJson(path.join(folder, sourceFile)) : {}
		const track = parseTrack(request, source)

		// Duration from the file itself, else from the source; never from a metadata provider
		const sourceDuration = typeof source.duration === "number" && source.duration > 0 ? source.duration : undefined
		const query: TrackQuery = {
			videoId,
			title: track.searchTitle,
			artist: track.artists[0],
			album: track.kind === "release" ? track.album : undefined,
			durationSec: (await options.probeDuration(path.join(folder, AUDIO_FILE))) ?? sourceDuration,
			kind: track.kind,
			baseline: { album: track.album, year: track.year },
		}
		const { metadata: found, sources, coverUrls, answers } = await resolveMetadata(query, options.providers)

		// What each provider answered, in a file named after it (an earlier run's files are replaced)
		const metadataDir = path.join(folder, METADATA_DIR)
		await fsp.rm(metadataDir, { recursive: true, force: true })
		await fsp.mkdir(metadataDir)
		for (const { provider, accepted, result } of answers) {
			await fsp.writeFile(path.join(metadataDir, `${provider}.json`), JSON.stringify({ provider, accepted, ...result }, null, 4))
		}

		// Cover: the first provider cover that downloads, then the extension's thumbnail, then the
		// one the download provider saved
		let cover: string | undefined
		const thumbnail = typeof request.thumbnail === "string" ? request.thumbnail : undefined
		for (const url of [...coverUrls, ...(thumbnail ? [thumbnail] : [])]) {
			if (await options.downloadCover(url, path.join(folder, COVER_FILE))) {
				cover = COVER_FILE
				break
			}
		}
		if (!cover && files.includes(SOURCE_THUMBNAIL_FILE)) cover = SOURCE_THUMBNAIL_FILE

		// Timed lyrics (UTF-8, no BOM, as returned); they never block the song
		let hasLrc = false
		await fsp.rm(path.join(folder, LRC_FILE), { force: true })
		if (found.syncedLyrics) {
			try {
				await fsp.writeFile(path.join(folder, LRC_FILE), found.syncedLyrics, "utf8")
				hasLrc = true
			} catch (error) {
				console.log(`error writing the lyrics of ${videoId}: ${String(error).substring(0, 200)}`)
			}
		}

		const trackFile: TrackFile = {
			videoId, title: track.title, artists: track.artists, artist: track.artist,
			albumArtist: found.albumArtist ?? track.albumArtist,
			album: found.album ?? track.album,
			year: found.year ?? track.year,
			versionTag: track.versionTag,
			trackNumber: found.trackNumber, trackTotal: found.trackTotal, discNumber: found.discNumber,
			genres: found.genres, isrc: found.isrc, ids: found.ids,
			lyrics: found.lyrics, hasLrc, cover, sources,
		}
		// Written last: it marks the folder as complete
		await fsp.writeFile(path.join(folder, TAGS_FILE), JSON.stringify(trackFile, null, 4))

		// A folder left by an earlier run of the same song is replaced
		const target = path.join(dirs.gathered, videoId)
		await fsp.rm(target, { recursive: true, force: true })
		await fsp.rename(folder, target)
		console.log(`Gathered ${videoId}`)
		return { status: "done" }
	}

	return {
		name: "gather", inputDir: dirs.downloaded, inputKind: "folder",
		tickMs: options.tickMs, maxAttempts: options.maxAttempts, handle,
	}
}
