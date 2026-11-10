import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import { moveSong } from "./musicLibrary.js"

/** A fresh music folder, index path and metadata root. */
function setup() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-"))
	const musicDir = path.join(root, "music")
	fs.mkdirSync(musicDir)
	return { root, musicDir, indexPath: path.join(root, "musicIndex.json") }
}

/** A finished song folder: <id>.mp3, resolved.json and optionally <id>.lrc. */
function makeSong(root: string, id: string, resolved: Record<string, unknown>, lrc?: string): string {
	const folder = path.join(root, "metadata", id)
	fs.mkdirSync(folder, { recursive: true })
	fs.writeFileSync(path.join(folder, `${id}.mp3`), `mp3 of ${id}`)
	fs.writeFileSync(path.join(folder, "resolved.json"), JSON.stringify({ videoId: id, ...resolved }))
	if (lrc) fs.writeFileSync(path.join(folder, `${id}.lrc`), lrc)
	return folder
}

const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), "utf8")
const index = (indexPath: string) => JSON.parse(read(indexPath))

test("moves the mp3 and its .lrc under the title and records it in the index", async () => {
	const { root, musicDir, indexPath } = setup()
	const folder = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"], year: "2017" }, "[00:01.00] hi")
	await moveSong(folder, musicDir, indexPath)

	assert.deepEqual(fs.readdirSync(musicDir).sort(), ["Stay.lrc", "Stay.mp3"])
	assert.equal(read(musicDir, "Stay.mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(read(musicDir, "Stay.lrc"), "[00:01.00] hi")
	assert.equal(fs.existsSync(path.join(folder, "aaaaaaaaaaa.mp3")), false)
	assert.equal(fs.existsSync(path.join(folder, "aaaaaaaaaaa.lrc")), false)
	const [entry] = index(indexPath)
	assert.equal(entry.videoId, "aaaaaaaaaaa")
	assert.equal(entry.fileName, "Stay.mp3")
	assert.equal(entry.artist, "A")
	assert.equal(entry.hasLrc, true)
})

test("a collision renames the existing mp3 and its .lrc together, then adds the new song", async () => {
	const { root, musicDir, indexPath } = setup()
	await moveSong(makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }, "lyrics A"), musicDir, indexPath)
	await moveSong(makeSong(root, "bbbbbbbbbbb", { title: "Stay", artists: ["B"] }, "lyrics B"), musicDir, indexPath)

	assert.deepEqual(fs.readdirSync(musicDir).sort(), ["Stay (A).lrc", "Stay (A).mp3", "Stay (B).lrc", "Stay (B).mp3"])
	assert.equal(read(musicDir, "Stay (A).mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(read(musicDir, "Stay (A).lrc"), "lyrics A")
	assert.equal(read(musicDir, "Stay (B).mp3"), "mp3 of bbbbbbbbbbb")
	assert.equal(read(musicDir, "Stay (B).lrc"), "lyrics B")
	const entries = index(indexPath)
	assert.deepEqual(entries.map((e: { fileName: string }) => e.fileName).sort(), ["Stay (A).mp3", "Stay (B).mp3"])
	assert.ok(entries.every((e: { hasLrc: boolean }) => e.hasLrc))
})

test("the same video id again discards the new copy and changes nothing", async () => {
	const { root, musicDir, indexPath } = setup()
	await moveSong(makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }), musicDir, indexPath)
	const again = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }, "new lrc")
	fs.writeFileSync(path.join(again, "aaaaaaaaaaa.mp3"), "a second download")
	await moveSong(again, musicDir, indexPath)

	assert.deepEqual(fs.readdirSync(musicDir), ["Stay.mp3"])
	assert.equal(read(musicDir, "Stay.mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(fs.existsSync(path.join(again, "aaaaaaaaaaa.mp3")), false)
	assert.equal(fs.existsSync(path.join(again, "aaaaaaaaaaa.lrc")), false)
	assert.equal(index(indexPath).length, 1)
})

test("a folder with tagError.txt or without resolved.json is not moved", async () => {
	const { root, musicDir, indexPath } = setup()
	const failed = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] })
	fs.writeFileSync(path.join(failed, "tagError.txt"), "boom")
	await moveSong(failed, musicDir, indexPath)

	const untagged = makeSong(root, "bbbbbbbbbbb", { title: "Other", artists: ["A"] })
	fs.rmSync(path.join(untagged, "resolved.json"))
	await moveSong(untagged, musicDir, indexPath)

	assert.deepEqual(fs.readdirSync(musicDir), [])
	assert.ok(fs.existsSync(path.join(failed, "aaaaaaaaaaa.mp3")))
	assert.ok(fs.existsSync(path.join(untagged, "bbbbbbbbbbb.mp3")))

	// deleting tagError.txt lets the next run move it
	fs.rmSync(path.join(failed, "tagError.txt"))
	await moveSong(failed, musicDir, indexPath)
	assert.deepEqual(fs.readdirSync(musicDir), ["Stay.mp3"])
})

test("a stray .lrc with no mp3 is never overwritten; the new .lrc stays in its folder", async () => {
	const { root, musicDir, indexPath } = setup()
	fs.writeFileSync(path.join(musicDir, "Stay.lrc"), "hand-made lyrics")
	const folder = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }, "downloaded lyrics")
	await moveSong(folder, musicDir, indexPath)

	assert.equal(read(musicDir, "Stay.mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(read(musicDir, "Stay.lrc"), "hand-made lyrics")
	assert.equal(read(folder, "aaaaaaaaaaa.lrc"), "downloaded lyrics")
	assert.equal(index(indexPath)[0].hasLrc, false)
})

test("a file put there by hand is never overwritten or renamed", async () => {
	const { root, musicDir, indexPath } = setup()
	fs.writeFileSync(path.join(musicDir, "Stay.mp3"), "hand-placed")
	await moveSong(makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }), musicDir, indexPath)

	assert.equal(read(musicDir, "Stay.mp3"), "hand-placed")
	assert.equal(read(musicDir, "Stay (A).mp3"), "mp3 of aaaaaaaaaaa")
})

test("an index entry whose file was deleted is ignored", async () => {
	const { root, musicDir, indexPath } = setup()
	await moveSong(makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }), musicDir, indexPath)
	fs.rmSync(path.join(musicDir, "Stay.mp3"))
	// the library was emptied: the same id is a new song again and takes the plain name
	await moveSong(makeSong(root, "bbbbbbbbbbb", { title: "Stay", artists: ["B"] }), musicDir, indexPath)

	assert.deepEqual(fs.readdirSync(musicDir), ["Stay.mp3"])
	assert.deepEqual(index(indexPath).map((e: { videoId: string }) => e.videoId), ["bbbbbbbbbbb"])
})
