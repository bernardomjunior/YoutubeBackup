import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import type { DownloadProvider, DownloadResult } from "../../src/download/providers/types.js"
import { makeWorkDirs, type WorkDirs } from "../../src/pipeline/workDirs.js"
import { createDownloadStage } from "../../src/download/downloadStage.js"

const ID = "abcdefghijk"

/** A provider whose `download` is `run`; `calls` counts how often it was asked. */
function provider(name: string, run: (videoId: string, destDir: string) => Promise<DownloadResult>) {
	const calls: string[] = []
	const value: DownloadProvider = {
		name, isAvailable: () => true,
		download: async (videoId, destDir) => {
			calls.push(videoId)
			return run(videoId, destDir)
		},
	}
	return { value, calls }
}

/** A provider that writes an audio file (and a thumbnail) the way a real tool would. */
const working = (name = "good") => provider(name, async (videoId, destDir) => {
	const audioFile = path.join(destDir, `${videoId}.mp3`)
	const thumbnailFile = path.join(destDir, `${videoId}.jpg`)
	fs.writeFileSync(audioFile, "audio bytes")
	fs.writeFileSync(thumbnailFile, "image bytes")
	return { status: "ok", audioFile, thumbnailFile, source: { title: "Stay", duration: 210 } }
})

function setup(providers: DownloadProvider[], inLibrary = false) {
	const dirs: WorkDirs = makeWorkDirs(fs.mkdtempSync(path.join(os.tmpdir(), "download-")))
	const requestFile = path.join(dirs.requests, `${ID}.json`)
	fs.writeFileSync(requestFile, JSON.stringify({ videoId: ID, title: "from the extension", thumbnail: "https://example.invalid/t.jpg" }))
	const stage = createDownloadStage({
		dirs, providers, tickMs: 1000, maxAttempts: 3, timeoutMs: 5000,
		isInLibrary: async () => inLibrary,
		// "audio" here is any file that does not say it is broken; the real check is ffprobe
		probeDuration: async (file) => (fs.readFileSync(file, "utf8").includes("broken") ? undefined : 1),
	})
	return { dirs, requestFile, run: () => stage.handle(ID, requestFile) }
}

const readJsonFile = (...parts: string[]) => JSON.parse(fs.readFileSync(path.join(...parts), "utf8"))

test("a valid download is delivered to downloaded/ and only then the request is removed", async () => {
	const good = working()
	const { dirs, requestFile, run } = setup([good.value])
	assert.deepEqual(await run(), { status: "done" })

	const folder = path.join(dirs.downloaded, ID)
	assert.deepEqual(fs.readdirSync(folder).sort(), ["audio.mp3", "extension.json", "good.json", "source-thumbnail.jpg"])
	assert.equal(fs.readFileSync(path.join(folder, "audio.mp3"), "utf8"), "audio bytes")
	assert.deepEqual(readJsonFile(folder, "good.json"), { provider: "good", title: "Stay", duration: 210 })
	assert.equal(readJsonFile(folder, "extension.json").title, "from the extension")
	assert.equal(fs.existsSync(requestFile), false)
	assert.deepEqual(fs.readdirSync(dirs.downloading), [])
})

test("a failed download keeps the request and leaves nothing behind", async () => {
	const bad = provider("bad", async (_id, destDir) => {
		fs.writeFileSync(path.join(destDir, "partial.part"), "half a file")
		return { status: "error", reason: "HTTP 429" }
	})
	const { dirs, requestFile, run } = setup([bad.value])
	const outcome = await run()
	assert.equal(outcome.status, "retry")
	assert.match(outcome.status === "retry" ? outcome.reason : "", /bad: HTTP 429/)
	assert.ok(fs.existsSync(requestFile))
	assert.deepEqual(fs.readdirSync(dirs.downloaded), [])
	assert.deepEqual(fs.readdirSync(dirs.downloading), [])
})

test("an answer without a usable audio file is not accepted", async () => {
	const missing = provider("missing", async (videoId, destDir) => ({ status: "ok", audioFile: path.join(destDir, `${videoId}.mp3`), source: {} }))
	const empty = provider("empty", async (videoId, destDir) => {
		const audioFile = path.join(destDir, `${videoId}.mp3`)
		fs.writeFileSync(audioFile, "")
		return { status: "ok", audioFile, source: {} }
	})
	const notAudio = provider("notAudio", async (videoId, destDir) => {
		const audioFile = path.join(destDir, `${videoId}.mp3`)
		fs.writeFileSync(audioFile, "broken html error page")
		return { status: "ok", audioFile, source: {} }
	})
	for (const bad of [missing, empty, notAudio]) {
		const { dirs, requestFile, run } = setup([bad.value])
		assert.equal((await run()).status, "retry", bad.value.name)
		assert.ok(fs.existsSync(requestFile), bad.value.name)
		assert.deepEqual(fs.readdirSync(dirs.downloaded), [], bad.value.name)
	}
})

test("the next provider is tried when one fails, in a clean folder", async () => {
	const bad = provider("bad", async (_id, destDir) => {
		fs.writeFileSync(path.join(destDir, "leftover.tmp"), "x")
		return { status: "error", reason: "tool is broken" }
	})
	const good = working()
	const { dirs, run } = setup([bad.value, good.value])
	assert.deepEqual(await run(), { status: "done" })
	assert.equal(readJsonFile(dirs.downloaded, ID, "good.json").provider, "good")
	assert.equal(fs.existsSync(path.join(dirs.downloaded, ID, "bad.json")), false)
	assert.equal(fs.existsSync(path.join(dirs.downloaded, ID, "leftover.tmp")), false)
})

test("it gives up only when every provider says the video is gone", async () => {
	const gone = () => provider("gone", async () => ({ status: "unavailable", reason: "Private video" }))
	const failing = provider("failing", async () => ({ status: "error", reason: "timeout" }))

	assert.equal((await setup([gone().value]).run()).status, "giveUp")
	assert.equal((await setup([gone().value, failing.value]).run()).status, "retry")
})

test("a provider that throws or is not available does not break the stage", async () => {
	const throwing = provider("throwing", async () => { throw new Error("bug in the provider") })
	assert.equal((await setup([throwing.value]).run()).status, "retry")

	const off: DownloadProvider = { ...working().value, name: "off", isAvailable: () => false }
	const { requestFile, run } = setup([off])
	assert.equal((await run()).status, "giveUp")
	assert.ok(fs.existsSync(requestFile))
})

test("a song already in the library or further down the line is dropped without a download", async () => {
	const inLibrary = working()
	const first = setup([inLibrary.value], true)
	assert.deepEqual(await first.run(), { status: "done" })
	assert.equal(fs.existsSync(first.requestFile), false)
	assert.deepEqual(inLibrary.calls, [])

	for (const stageFolder of ["downloaded", "gathered"] as const) {
		const good = working()
		const { dirs, requestFile, run } = setup([good.value])
		fs.mkdirSync(path.join(dirs[stageFolder], ID))
		assert.deepEqual(await run(), { status: "done" })
		assert.equal(fs.existsSync(requestFile), false)
		assert.deepEqual(good.calls, [])
	}
})
