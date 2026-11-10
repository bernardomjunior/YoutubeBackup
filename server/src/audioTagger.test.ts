import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { getVideoId, readTags, tagMp3 } from "./audioTagger.js"

const hasFfmpeg = ["ffmpeg", "ffprobe"].every((bin) => spawnSync(bin, ["-version"]).status === 0)
const skip = hasFfmpeg ? false : "ffmpeg/ffprobe are not installed"

const ID = "abcdefghijk"

/** A temp folder holding a 1-second silent <id>.mp3, a cover, data.json and an info json. */
function makeFolder(): string {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "tagger-"))
	execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", "-c:a", "libmp3lame", path.join(folder, `${ID}.mp3`)])
	execFileSync("ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x32", "-frames:v", "1", path.join(folder, "thumbnail.jpg")])
	fs.writeFileSync(path.join(folder, "data.json"), JSON.stringify({ title: "stale", author: "Stale Artist" }))
	fs.writeFileSync(path.join(folder, `${ID}.info.json`), JSON.stringify({
		title: "Stay", track: "Stay", artist: "Zedd", artists: ["Zedd"], album: "Stay Album", release_year: 2017,
	}))
	return folder
}

const lower = (tags: Record<string, string>) => Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]))

test("tagMp3 writes the tags, YOUTUBE_ID and the cover (read back with ffprobe)", { skip }, async () => {
	const folder = makeFolder()
	assert.equal(await tagMp3(folder, ID), true)

	const tags = lower(await readTags(path.join(folder, `${ID}.mp3`)))
	assert.equal(tags.youtube_id, ID)
	assert.equal(tags.comment, `https://music.youtube.com/watch?v=${ID}`)
	assert.equal(tags.title, "Stay")
	assert.equal(tags.artist, "Zedd")
	assert.equal(tags.album, "Stay Album")
	assert.equal(tags.date, "2017")

	const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", path.join(folder, `${ID}.mp3`)]).toString()
	assert.ok(streams.includes("video"), "the cover stream is missing")

	const resolved = JSON.parse(fs.readFileSync(path.join(folder, "resolved.json"), "utf8"))
	assert.equal(resolved.videoId, ID)
	assert.equal(resolved.title, "Stay")
	assert.deepEqual(resolved.artists, ["Zedd"])
	assert.equal(fs.existsSync(path.join(folder, "tagError.txt")), false)
	assert.equal(fs.existsSync(path.join(folder, `tagging-${ID}.mp3`)), false)
})

test("getVideoId reads YOUTUBE_ID, then the comment URL", { skip }, async () => {
	const folder = makeFolder()
	await tagMp3(folder, ID)
	assert.equal(await getVideoId(path.join(folder, `${ID}.mp3`)), ID)

	// a file with only the comment URL (no YOUTUBE_ID)
	const onlyComment = path.join(folder, "only-comment.mp3")
	execFileSync("ffmpeg", ["-loglevel", "error", "-i", path.join(folder, `${ID}.mp3`), "-map_metadata", "-1", "-c", "copy",
		"-metadata", "comment=https://music.youtube.com/watch?v=zyxwvutsrqp", onlyComment])
	assert.equal(await getVideoId(onlyComment), "zyxwvutsrqp")

	// no id at all, and a file that is not audio
	const nothing = path.join(folder, "nothing.mp3")
	execFileSync("ffmpeg", ["-loglevel", "error", "-i", path.join(folder, `${ID}.mp3`), "-map_metadata", "-1", "-c", "copy", nothing])
	assert.equal(await getVideoId(nothing), undefined)
	assert.equal(await getVideoId(path.join(folder, "data.json")), undefined)
})

test("a corrupted mp3 writes tagError.txt and no resolved.json", { skip }, async () => {
	const folder = makeFolder()
	fs.writeFileSync(path.join(folder, `${ID}.mp3`), "this is not an mp3")
	assert.equal(await tagMp3(folder, ID), false)
	assert.ok(fs.existsSync(path.join(folder, "tagError.txt")))
	assert.equal(fs.existsSync(path.join(folder, "resolved.json")), false)
	assert.equal(fs.readFileSync(path.join(folder, `${ID}.mp3`), "utf8"), "this is not an mp3")
})

test("a missing mp3 writes tagError.txt", { skip }, async () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "tagger-"))
	assert.equal(await tagMp3(folder, ID), false)
	assert.ok(fs.existsSync(path.join(folder, "tagError.txt")))
})
