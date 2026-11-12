import path from "path";
import fsp from "fs/promises";
import type { StageSettings } from "../core/config.js"
import type { DownloadProvider } from "./providers/types.js"
import { AUDIO_FILE, EXTENSION_FILE, SOURCE_THUMBNAIL_FILE, sourceFileName } from "../pipeline/jobFiles.js"
import type { Stage, StageOutcome } from "../pipeline/stageRunner.js"
import type { WorkDirs } from "../pipeline/workDirs.js"
import { readJson } from "../core/jsonFile.js"

export interface DownloadStageOptions extends StageSettings {
	dirs: WorkDirs
	/** Tried in order until one delivers a valid audio file. */
	providers: DownloadProvider[]
	/** True if the song is already in the music library: it is then not downloaded again. */
	isInLibrary(videoId: string): Promise<boolean>
	/** The audio's duration in seconds, or undefined if the file is not readable audio. */
	probeDuration(file: string): Promise<number | undefined>
	/** Longest time one download may take. */
	timeoutMs: number
}

const exists = (file: string): Promise<boolean> => fsp.access(file).then(() => true, () => false)

/**
 * The download stage: `requests/<id>.json` in, `downloaded/<id>/` out.
 *
 * It asks the download providers for the audio and accepts the answer only if the file exists,
 * is not empty and is readable audio. The song is built in `downloading/<id>/` and delivered with
 * one rename; the request file is removed only after that, so a failure at any point leaves the
 * request in place for the next attempt. It knows no download tool and no other stage.
 */
export function createDownloadStage(options: DownloadStageOptions): Stage {
	const { dirs, providers } = options

	async function handle(videoId: string, requestFile: string): Promise<StageOutcome> {
		// Nothing to do for a song that is already in the library or further down the line
		const alreadyHandled = (await options.isInLibrary(videoId))
			|| (await exists(path.join(dirs.downloaded, videoId)))
			|| (await exists(path.join(dirs.gathered, videoId)))
		if (alreadyHandled) {
			await fsp.rm(requestFile, { force: true })
			return { status: "done" }
		}

		const available = providers.filter((p) => p.isAvailable())
		if (!available.length) return { status: "giveUp", reason: "no download provider is available (see DOWNLOAD_PROVIDERS)" }

		const scratch = path.join(dirs.downloading, videoId)
		const failures: string[] = []
		let gone = 0
		for (const provider of available) {
			// A fresh folder for each provider, so one never sees the leftovers of another
			await fsp.rm(scratch, { recursive: true, force: true })
			await fsp.mkdir(scratch, { recursive: true })

			const result = await provider.download(videoId, scratch, AbortSignal.timeout(options.timeoutMs))
				.catch((error) => ({ status: "error" as const, reason: String(error) }))
			if (result.status !== "ok") {
				if (result.status === "unavailable") gone++
				failures.push(`${provider.name}: ${result.reason}`)
				continue
			}

			const size = await fsp.stat(result.audioFile).then((s) => s.size, () => 0)
			if (!size || !(await options.probeDuration(result.audioFile))) {
				failures.push(`${provider.name}: the file it returned is missing, empty or not audio`)
				continue
			}

			// Give the files their stage-neutral names, then deliver the folder with one rename
			await fsp.rename(result.audioFile, path.join(scratch, AUDIO_FILE))
			if (result.thumbnailFile) {
				await fsp.rename(result.thumbnailFile, path.join(scratch, SOURCE_THUMBNAIL_FILE)).catch(() => { })
			}
			await fsp.writeFile(path.join(scratch, sourceFileName(provider.name)), JSON.stringify({ provider: provider.name, ...result.source }, null, 4))
			const request = await readJson(requestFile)
			await fsp.writeFile(path.join(scratch, EXTENSION_FILE), JSON.stringify({ ...request, videoId }, null, 4))
			await fsp.rename(scratch, path.join(dirs.downloaded, videoId))
			await fsp.rm(requestFile, { force: true })
			console.log(`Downloaded ${videoId} with ${provider.name}`)
			return { status: "done" }
		}

		await fsp.rm(scratch, { recursive: true, force: true })
		const reason = failures.join("\n")
		// Only when every provider says the video is gone is it pointless to try again
		return gone === available.length ? { status: "giveUp", reason } : { status: "retry", reason }
	}

	return {
		name: "download", inputDir: dirs.requests, inputKind: "file",
		tickMs: options.tickMs, maxAttempts: options.maxAttempts, handle,
	}
}
