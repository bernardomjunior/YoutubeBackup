import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { getVideoId, readTags, tagMp3 } from "./audioTagger.js"
import type { MetadataProvider, TrackMetadata } from "./metadataProviders/types.js"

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
	assert.equal(await tagMp3(folder, ID, []), true)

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
	await tagMp3(folder, ID, [])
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
	assert.equal(await tagMp3(folder, ID, []), false)
	assert.ok(fs.existsSync(path.join(folder, "tagError.txt")))
	assert.equal(fs.existsSync(path.join(folder, "resolved.json")), false)
	assert.equal(fs.readFileSync(path.join(folder, `${ID}.mp3`), "utf8"), "this is not an mp3")
})

test("a missing mp3 writes tagError.txt", { skip }, async () => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), "tagger-"))
	assert.equal(await tagMp3(folder, ID, []), false)
	assert.ok(fs.existsSync(path.join(folder, "tagError.txt")))
})

/** A provider that returns fixed metadata, so no network is used. */
const fake = (metadata: Partial<TrackMetadata>, name = "fake"): MetadataProvider => ({
	name, requiresKey: false, provides: Object.keys(metadata) as (keyof TrackMetadata)[],
	isAvailable: () => true, lookup: async () => ({ status: "match", confidence: 1, metadata }),
})

test("provider metadata, lyrics (USLT) and the .lrc file are written", { skip }, async () => {
	const folder = makeFolder()
	const providers = [fake({
		album: "Provider Album", year: "2014", trackNumber: 3, trackTotal: 10, discNumber: 1,
		genres: ["Pop"], isrc: "GBUM71308833", lyrics: "line one\nline two",
		syncedLyrics: "[00:01.00] line one\n[00:02.00] line two", ids: { musicbrainzRecording: "rec-id" },
	})]
	assert.equal(await tagMp3(folder, ID, providers), true)

	const tags = lower(await readTags(path.join(folder, `${ID}.mp3`)))
	assert.equal(tags.album, "Provider Album")
	assert.equal(tags.date, "2014")
	assert.equal(tags.track, "3/10")
	assert.equal(tags.disc, "1")
	assert.equal(tags.genre, "Pop")
	assert.equal(tags.tsrc ?? tags.isrc, "GBUM71308833")
	assert.equal(tags["musicbrainz recording id"], "rec-id")
	const lyricsKey = Object.keys(tags).find((k) => k.startsWith("lyrics"))
	assert.ok(lyricsKey, `no lyrics frame in ${Object.keys(tags).join(", ")}`)
	assert.equal(tags[lyricsKey], "line one\nline two")

	assert.equal(fs.readFileSync(path.join(folder, `${ID}.lrc`), "utf8"), "[00:01.00] line one\n[00:02.00] line two")
	const resolved = JSON.parse(fs.readFileSync(path.join(folder, "resolved.json"), "utf8"))
	assert.equal(resolved.album, "Provider Album")
	assert.equal(resolved.hasLrc, true)
	assert.deepEqual(resolved.sources.album, "fake")
})

test("no .lrc is written without timed lyrics, and a throwing provider does not fail tagging", { skip }, async () => {
	const folder = makeFolder()
	const broken: MetadataProvider = {
		name: "broken", requiresKey: false, provides: ["album"], isAvailable: () => true,
		lookup: async () => { throw new Error("boom") },
	}
	assert.equal(await tagMp3(folder, ID, [broken, fake({ lyrics: "only plain" })]), true)
	assert.equal(fs.existsSync(path.join(folder, `${ID}.lrc`)), false)
	const tags = lower(await readTags(path.join(folder, `${ID}.mp3`)))
	assert.equal(tags.album, "Stay Album") // the parser's own value is the fallback
})
