import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import { migrateLegacyData } from "../../src/pipeline/migrate.js"
import { makeWorkDirs } from "../../src/pipeline/workDirs.js"

const FINISHED = "aaaaaaaaaaa"
const UNTAGGED = "bbbbbbbbbbb"
const FAILED = "ccccccccccc"

test("old metadata folders and the retry list move into the work folders, once", async () => {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-"))
	const dirs = makeWorkDirs(path.join(root, "work"))
	const metadata = path.join(root, "metadata")

	// a finished song: only the audit files are left
	fs.mkdirSync(path.join(metadata, FINISHED), { recursive: true })
	fs.writeFileSync(path.join(metadata, FINISHED, "resolved.json"), "{}")

	// a song whose tagging had failed: the mp3 is still there
	const untagged = path.join(metadata, UNTAGGED)
	fs.mkdirSync(untagged)
	fs.writeFileSync(path.join(untagged, `${UNTAGGED}.mp3`), "audio")
	fs.writeFileSync(path.join(untagged, `${UNTAGGED}.jpg`), "image")
	fs.writeFileSync(path.join(untagged, "data.json"), JSON.stringify({ title: "Stay", author: "Zedd" }))
	fs.writeFileSync(path.join(untagged, `Stay [${UNTAGGED}].info.json`), JSON.stringify({ title: "Stay", duration: 210, formats: ["many"] }))
	fs.writeFileSync(path.join(untagged, "tagError.txt"), "boom")

	fs.mkdirSync(path.join(root, "src"))
	fs.writeFileSync(path.join(root, "src", "musicBackup.txt"), `${FAILED}\nnot an id\n\n`)

	await migrateLegacyData(root, dirs)

	assert.deepEqual(fs.readdirSync(path.join(dirs.done, FINISHED)), ["resolved.json"])
	const downloaded = path.join(dirs.downloaded, UNTAGGED)
	assert.equal(fs.readFileSync(path.join(downloaded, "audio.mp3"), "utf8"), "audio")
	assert.equal(fs.readFileSync(path.join(downloaded, "source-thumbnail.jpg"), "utf8"), "image")
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(downloaded, "source.json"), "utf8")), { provider: "ytdlp", title: "Stay", duration: 210 })
	assert.deepEqual(JSON.parse(fs.readFileSync(path.join(downloaded, "request.json"), "utf8")), { title: "Stay", author: "Zedd", videoId: UNTAGGED })
	assert.equal(fs.existsSync(path.join(downloaded, "tagError.txt")), false)
	assert.deepEqual(fs.readdirSync(dirs.requests), [`${FAILED}.json`])
	assert.equal(fs.existsSync(metadata), false)
	assert.equal(fs.existsSync(path.join(root, "src", "musicBackup.txt")), false)

	// a second run finds nothing to do and changes nothing
	await migrateLegacyData(root, dirs)
	assert.deepEqual(fs.readdirSync(dirs.requests), [`${FAILED}.json`])
	assert.deepEqual(fs.readdirSync(dirs.done), [FINISHED])
})
