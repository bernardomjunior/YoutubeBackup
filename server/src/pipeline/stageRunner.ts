import path from "path";
import fsp from "fs/promises";
import { isValidVideoId } from "../core/validation.js"

/** What a stage reports for one song. */
export type StageOutcome =
	/** The song left this stage's input folder (delivered to the next stage, or dropped). */
	| { status: "done" }
	/** It failed and may work later: counts as one attempt. */
	| { status: "retry"; reason: string }
	/** It can never work (for example the video was removed): no more attempts. */
	| { status: "giveUp"; reason: string }

export interface Stage {
	/** Used in the log lines, e.g. "download". */
	name: string
	/** Folder this stage takes its songs from. */
	inputDir: string
	/** "file": a song is `<id>.json`. "folder": a song is the folder `<id>/`. */
	inputKind: "file" | "folder"
	/** Time between two runs; a run handles one song at most. */
	tickMs: number
	/** Failed attempts after which a song is left alone until the server restarts. */
	maxAttempts: number
	/** Handles one song. It may throw: that counts as a failed attempt. */
	handle(videoId: string, inputPath: string): Promise<StageOutcome>
}

/** What one tick did. */
export type TickResult = "idle" | "done" | "retry" | "parked"

export interface StageRunner {
	/** Handles one waiting song at most. `now` is the current time in ms (tests pass their own). */
	tick(now?: number): Promise<TickResult>
	/** Runs `tick` every `tickMs`, each run starting only after the previous one finished. */
	start(): void
	stop(): void
}

/**
 * Runs one stage. Every tick it lists the input folder and handles the oldest song that is
 * allowed to run. Stages share nothing but the folders: this function knows no stage by name.
 *
 * A failed song stays where it is and is tried again after a growing wait (`tickMs` times 2, 4,
 * 8...). After `maxAttempts` failures it is *parked*: skipped until the process restarts. The
 * count is kept in memory on purpose, so a restart is what lets a parked song be tried again.
 * The last error is written next to the song as `<id>.error.txt` and removed when it succeeds.
 */
export function createStageRunner(stage: Stage): StageRunner {
	const attempts = new Map<string, { count: number; notBefore: number }>()
	const parked = new Set<string>()
	let timer: NodeJS.Timeout | undefined
	let running = false

	const errorFile = (id: string): string => path.join(stage.inputDir, `${id}.error.txt`)

	/** The songs waiting in the input folder, oldest first. */
	async function waiting(): Promise<{ id: string; inputPath: string }[]> {
		const found: { id: string; inputPath: string; time: number }[] = []
		for (const entry of await fsp.readdir(stage.inputDir, { withFileTypes: true })) {
			let id: string
			if (stage.inputKind === "folder") {
				if (!entry.isDirectory()) continue
				id = entry.name
			} else {
				if (!entry.isFile() || !entry.name.endsWith(".json")) continue
				id = entry.name.slice(0, -".json".length)
			}
			if (!isValidVideoId(id)) continue
			const inputPath = path.join(stage.inputDir, entry.name)
			const time = await fsp.stat(inputPath).then((s) => s.mtimeMs, () => 0)
			found.push({ id, inputPath, time })
		}
		return found.sort((a, b) => a.time - b.time)
	}

	async function fail(id: string, reason: string, final: boolean, now: number): Promise<TickResult> {
		const count = (attempts.get(id)?.count ?? 0) + 1
		const isParked = final || count >= stage.maxAttempts
		const report = `${new Date().toISOString()}\nstage: ${stage.name}\nattempt: ${count} of ${stage.maxAttempts}\n${reason}\n`
		await fsp.writeFile(errorFile(id), report).catch(() => { })
		if (isParked) {
			parked.add(id)
			attempts.delete(id)
			console.log(`parked ${id} in ${stage.name} after ${count} attempt(s), until the server restarts: ${reason.substring(0, 200)}`)
			return "parked"
		}
		attempts.set(id, { count, notBefore: now + stage.tickMs * 2 ** count })
		console.log(`${stage.name} failed for ${id} (attempt ${count} of ${stage.maxAttempts}): ${reason.substring(0, 200)}`)
		return "retry"
	}

	async function tick(now: number = Date.now()): Promise<TickResult> {
		let jobs: { id: string; inputPath: string }[]
		try {
			jobs = await waiting()
		} catch (error) {
			console.log(`${stage.name}: cannot read ${stage.inputDir}: ${String(error).substring(0, 200)}`)
			return "idle"
		}
		const job = jobs.find((j) => !parked.has(j.id) && (attempts.get(j.id)?.notBefore ?? 0) <= now)
		if (!job) return "idle"

		let outcome: StageOutcome
		try {
			outcome = await stage.handle(job.id, job.inputPath)
		} catch (error) {
			outcome = { status: "retry", reason: String(error) }
		}
		if (outcome.status === "done") {
			attempts.delete(job.id)
			await fsp.rm(errorFile(job.id), { force: true }).catch(() => { })
			return "done"
		}
		return fail(job.id, outcome.reason, outcome.status === "giveUp", now)
	}

	return {
		tick,
		start() {
			if (running) return
			running = true
			const loop = async (): Promise<void> => {
				if (!running) return
				await tick().catch((error) => console.log(`${stage.name}: ${String(error).substring(0, 200)}`))
				if (running) timer = setTimeout(loop, stage.tickMs)
			}
			void loop()
		},
		stop() {
			running = false
			clearTimeout(timer)
		},
	}
}
