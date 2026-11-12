import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import { createStageRunner, type Stage, type StageOutcome } from "../../src/pipeline/stageRunner.js"

const A = "aaaaaaaaaaa"
const B = "bbbbbbbbbbb"

/** A stage over a fresh temp folder whose handler is `handle`; `calls` lists the ids it was given. */
function setup(handle: (id: string, inputPath: string) => Promise<StageOutcome>, overrides: Partial<Stage> = {}) {
	const inputDir = fs.mkdtempSync(path.join(os.tmpdir(), "stage-"))
	const calls: string[] = []
	const stage: Stage = {
		name: "test", inputDir, inputKind: "file", tickMs: 1000, maxAttempts: 3,
		handle: async (id, inputPath) => {
			calls.push(id)
			return handle(id, inputPath)
		},
		...overrides,
	}
	return { inputDir, calls, stage, runner: createStageRunner(stage) }
}

/** Adds `<id>.json` with a given age, so the order of the songs is known. */
function addRequest(inputDir: string, id: string, ageSeconds = 0): string {
	const file = path.join(inputDir, `${id}.json`)
	fs.writeFileSync(file, "{}")
	const time = new Date(Date.now() - ageSeconds * 1000)
	fs.utimesSync(file, time, time)
	return file
}

const done = async (_id: string, inputPath: string): Promise<StageOutcome> => {
	fs.rmSync(inputPath, { recursive: true })
	return { status: "done" }
}

test("an empty folder is idle, and files that are not songs are ignored", async () => {
	const { inputDir, calls, runner } = setup(done)
	fs.writeFileSync(path.join(inputDir, "notes.txt"), "x")
	fs.writeFileSync(path.join(inputDir, "short.json"), "{}")
	fs.writeFileSync(path.join(inputDir, `.${A}.tmp`), "{}")
	fs.mkdirSync(path.join(inputDir, B)) // a folder is not a song for a "file" stage
	assert.equal(await runner.tick(), "idle")
	assert.deepEqual(calls, [])
})

test("one song per tick, oldest first", async () => {
	const { inputDir, calls, runner } = setup(done)
	addRequest(inputDir, B, 10)
	addRequest(inputDir, A, 20)
	assert.equal(await runner.tick(), "done")
	assert.deepEqual(calls, [A])
	assert.equal(await runner.tick(), "done")
	assert.deepEqual(calls, [A, B])
	assert.equal(await runner.tick(), "idle")
})

test("a folder stage takes folders named after a video id", async () => {
	const { inputDir, calls, runner } = setup(done, { inputKind: "folder" })
	fs.mkdirSync(path.join(inputDir, A))
	fs.mkdirSync(path.join(inputDir, "not-a-video-id-folder"))
	fs.writeFileSync(path.join(inputDir, `${B}.json`), "{}")
	assert.equal(await runner.tick(), "done")
	assert.equal(await runner.tick(), "idle")
	assert.deepEqual(calls, [A])
})

test("a failed song waits longer after each attempt and is parked at the limit", async () => {
	const { inputDir, calls, runner } = setup(async () => ({ status: "retry", reason: "no network" }))
	const file = addRequest(inputDir, A)
	const errorFile = path.join(inputDir, `${A}.error.txt`)

	assert.equal(await runner.tick(0), "retry")
	assert.match(fs.readFileSync(errorFile, "utf8"), /attempt: 1 of 3\nno network/)
	// attempt 1 failed at 0: the next one is allowed from 2 ticks later
	assert.equal(await runner.tick(1999), "idle")
	assert.equal(await runner.tick(2000), "retry")
	// attempt 2 failed at 2000: the next one is allowed from 4 ticks later
	assert.equal(await runner.tick(5999), "idle")
	assert.equal(await runner.tick(6000), "parked")
	assert.match(fs.readFileSync(errorFile, "utf8"), /attempt: 3 of 3/)

	// parked: never picked again by this runner, however much time passes
	assert.equal(await runner.tick(10_000_000), "idle")
	assert.equal(calls.length, 3)
	assert.ok(fs.existsSync(file), "the request must stay for the next start")
})

test("a new runner (a restart) tries a parked song again", async () => {
	const { inputDir, stage, calls, runner } = setup(async () => ({ status: "retry", reason: "boom" }), { maxAttempts: 1 })
	addRequest(inputDir, A)
	assert.equal(await runner.tick(0), "parked")
	assert.equal(await runner.tick(1_000_000), "idle")

	const restarted = createStageRunner(stage)
	assert.equal(await restarted.tick(0), "parked")
	assert.equal(calls.length, 2)
})

test("giveUp parks at once", async () => {
	const { inputDir, calls, runner } = setup(async () => ({ status: "giveUp", reason: "video removed" }))
	addRequest(inputDir, A)
	assert.equal(await runner.tick(0), "parked")
	assert.equal(await runner.tick(1_000_000), "idle")
	assert.equal(calls.length, 1)
})

test("a handler that throws counts as a failed attempt", async () => {
	const { inputDir, runner } = setup(async () => { throw new Error("unexpected") })
	addRequest(inputDir, A)
	assert.equal(await runner.tick(0), "retry")
	assert.match(fs.readFileSync(path.join(inputDir, `${A}.error.txt`), "utf8"), /unexpected/)
})

test("a waiting song does not block the others, and success removes its error file", async () => {
	let failA = true
	const { inputDir, calls, runner } = setup(async (id, inputPath) => {
		if (id === A && failA) return { status: "retry", reason: "later" }
		return done(id, inputPath)
	})
	addRequest(inputDir, A, 20)
	addRequest(inputDir, B, 10)
	assert.equal(await runner.tick(0), "retry") // A fails and now waits
	assert.equal(await runner.tick(1), "done")  // B runs meanwhile
	assert.deepEqual(calls, [A, B])

	failA = false
	assert.equal(await runner.tick(2000), "done")
	assert.equal(fs.existsSync(path.join(inputDir, `${A}.error.txt`)), false)
})

test("start runs the ticks at least tickMs apart, and stop ends them", async () => {
	const starts: number[] = []
	const { inputDir, runner } = setup(async (id, inputPath) => {
		starts.push(Date.now())
		return done(id, inputPath)
	}, { tickMs: 120 })
	addRequest(inputDir, A, 20)
	addRequest(inputDir, B, 10)
	runner.start()
	await new Promise((resolve) => setTimeout(resolve, 400))
	runner.stop()
	assert.equal(starts.length, 2)
	assert.ok(starts[1] - starts[0] >= 115, `the second song started ${starts[1] - starts[0]} ms after the first`)
})
