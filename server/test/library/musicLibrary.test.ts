import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import { moveSong } from "../../src/library/musicLibrary.js"

/** A fresh music folder, index path and metadata root. */
function setup() {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), "library-"))
	const musicDir = path.join(root, "music")
	fs.mkdirSync(musicDir)
	return { root, musicDir, indexPath: path.join(root, "musicIndex.json") }
}

/** A tagged song folder: tagged.mp3, track.json and optionally lyrics.lrc. */
function makeSong(root: string, id: string, track: Record<string, unknown>, lrc?: string): string {
	const folder = path.join(root, "gathered", id)
	fs.mkdirSync(folder, { recursive: true })
	fs.writeFileSync(path.join(folder, "tagged.mp3"), `mp3 of ${id}`)
	fs.writeFileSync(path.join(folder, "track.json"), JSON.stringify({ videoId: id, ...track }))
	if (lrc) fs.writeFileSync(path.join(folder, "lyrics.lrc"), lrc)
	return folder
}

const read = (...parts: string[]) => fs.readFileSync(path.join(...parts), "utf8")
const index = (indexPath: string) => JSON.parse(read(indexPath))

test("moves the mp3 and its .lrc under the title and records it in the index", async () => {
	const { root, musicDir, indexPath } = setup()
	const folder = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"], year: "2017" }, "[00:01.00] hi")
	assert.equal(await moveSong(folder, musicDir, indexPath), true)

	assert.deepEqual(fs.readdirSync(musicDir).sort(), ["Stay.lrc", "Stay.mp3"])
	assert.equal(read(musicDir, "Stay.mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(read(musicDir, "Stay.lrc"), "[00:01.00] hi")
	assert.equal(fs.existsSync(path.join(folder, "tagged.mp3")), false)
	assert.equal(fs.existsSync(path.join(folder, "lyrics.lrc")), false)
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
	fs.writeFileSync(path.join(again, "tagged.mp3"), "a second download")
	assert.equal(await moveSong(again, musicDir, indexPath), true)

	assert.deepEqual(fs.readdirSync(musicDir), ["Stay.mp3"])
	assert.equal(read(musicDir, "Stay.mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(fs.existsSync(path.join(again, "tagged.mp3")), false)
	assert.equal(fs.existsSync(path.join(again, "lyrics.lrc")), false)
	assert.equal(index(indexPath).length, 1)
})

test("a folder without track.json, without a title or without tagged.mp3 is not moved", async () => {
	const { root, musicDir, indexPath } = setup()
	const noTrack = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] })
	fs.rmSync(path.join(noTrack, "track.json"))
	assert.equal(await moveSong(noTrack, musicDir, indexPath), false)

	const noTitle = makeSong(root, "bbbbbbbbbbb", { artists: ["A"] })
	assert.equal(await moveSong(noTitle, musicDir, indexPath), false)

	// only the untagged audio is there: the tag stage has not finished
	const untagged = makeSong(root, "ccccccccccc", { title: "Other", artists: ["A"] })
	fs.renameSync(path.join(untagged, "tagged.mp3"), path.join(untagged, "audio.mp3"))
	assert.equal(await moveSong(untagged, musicDir, indexPath), false)

	assert.deepEqual(fs.readdirSync(musicDir), [])
	assert.ok(fs.existsSync(path.join(noTrack, "tagged.mp3")))
	assert.ok(fs.existsSync(path.join(noTitle, "tagged.mp3")))
	assert.ok(fs.existsSync(path.join(untagged, "audio.mp3")))
})

test("a stray .lrc with no mp3 is never overwritten; the new .lrc stays in its folder", async () => {
	const { root, musicDir, indexPath } = setup()
	fs.writeFileSync(path.join(musicDir, "Stay.lrc"), "hand-made lyrics")
	const folder = makeSong(root, "aaaaaaaaaaa", { title: "Stay", artists: ["A"] }, "downloaded lyrics")
	await moveSong(folder, musicDir, indexPath)

	assert.equal(read(musicDir, "Stay.mp3"), "mp3 of aaaaaaaaaaa")
	assert.equal(read(musicDir, "Stay.lrc"), "hand-made lyrics")
	assert.equal(read(folder, "lyrics.lrc"), "downloaded lyrics")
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
