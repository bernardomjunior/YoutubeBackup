import path from "path";
import fsp from "fs/promises";
import type { StageSettings } from "../core/config.js"
import { AUDIO_FILE, TAGGED_FILE, TRACK_FILE, toTrackFile } from "../pipeline/jobFiles.js"
import type { Stage, StageOutcome } from "../pipeline/stageRunner.js"
import type { WorkDirs } from "../pipeline/workDirs.js"
import { writeTaggedCopy } from "./audioTagger.js"
import { readJson } from "../core/jsonFile.js"
import { readIndex } from "../library/musicIndex.js"
import { moveSong } from "../library/musicLibrary.js"

export interface TagStageOptions extends StageSettings {
	dirs: WorkDirs
	/** The music folder finished songs go to (asked for each song, so it can change while running). */
	getMusicDir(): Promise<string>
	/** The library index (which song went to which file). */
	indexFile: string
}

const exists = (file: string): Promise<boolean> => fsp.access(file).then(() => true, () => false)

/**
 * The tag stage: `gathered/<id>/` in, the music folder and `done/<id>/` out.
 *
 * It writes the values of track.json into the audio (audio.mp3 becomes tagged.mp3), moves the
 * result to the music folder under its final name, then keeps the rest of the folder in `done/`
 * as the audit trail. Local work only: it asks no outside server and knows no other stage.
 * Each step can be repeated, so a song interrupted half way continues where it stopped.
 */
export function createTagStage(options: TagStageOptions): Stage {
	const { dirs } = options

	async function handle(videoId: string, folder: string): Promise<StageOutcome> {
		const track = toTrackFile(await readJson(path.join(folder, TRACK_FILE)))
		if (!track) return { status: "giveUp", reason: `${TRACK_FILE} is missing or has no videoId/title` }
		if (track.videoId !== videoId) return { status: "giveUp", reason: `${TRACK_FILE} is for ${track.videoId}, not ${videoId}` }

		const musicDir = await options.getMusicDir()
		await fsp.mkdir(musicDir, { recursive: true })
		const audio = path.join(folder, AUDIO_FILE)
		const tagged = path.join(folder, TAGGED_FILE)

		let moved = false
		if (!(await exists(tagged))) {
			if (await exists(audio)) {
				const cover = track.cover && (await exists(path.join(folder, track.cover))) ? path.join(folder, track.cover) : undefined
				const working = path.join(folder, "tagging.mp3")
				await writeTaggedCopy(audio, working, track, cover)
				await fsp.rename(working, tagged)
				await fsp.rm(audio, { force: true })
				console.log(`Tagged ${videoId}`)
			} else {
				// No audio at all: fine only if an earlier, interrupted run already moved it
				const index = await readIndex(options.indexFile, musicDir)
				if (!index.some((e) => e.videoId === videoId)) return { status: "giveUp", reason: "the folder has no audio" }
				moved = true
			}
		} else {
			// Left by an interrupted run that had already tagged the song
			await fsp.rm(audio, { force: true })
		}

		if (!moved && !(await moveSong(folder, musicDir, options.indexFile))) {
			return { status: "retry", reason: "the song could not be moved to the music folder (see the log)" }
		}

		// The folder (without the mp3) becomes the audit trail; one from an earlier run is replaced
		const target = path.join(dirs.done, videoId)
		await fsp.rm(target, { recursive: true, force: true })
		await fsp.rename(folder, target)
		return { status: "done" }
	}

	return {
		name: "tag", inputDir: dirs.gathered, inputKind: "folder",
		tickMs: options.tickMs, maxAttempts: options.maxAttempts, handle,
	}
}
