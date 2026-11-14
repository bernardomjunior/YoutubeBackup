/** The gather and tag stages run one after the other on a real (generated) mp3, read back with ffprobe. */
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "child_process"
import fs from "fs"
import os from "os"
import path from "path"
import { ffmpegPath, ffprobePath } from "../../src/core/paths.js"
import { getVideoId, probeDuration, readTags } from "../../src/tag/audioTagger.js"
import type { MetadataProvider, TrackMetadata } from "../../src/gather/providers/types.js"
import { makeWorkDirs, type WorkDirs } from "../../src/pipeline/workDirs.js"
import { createGatherStage } from "../../src/gather/gatherStage.js"
import { createTagStage } from "../../src/tag/tagStage.js"

const hasFfmpeg = [ffmpegPath, ffprobePath].every((bin) => spawnSync(bin, ["-version"]).status === 0)
const skip = hasFfmpeg ? false : "ffmpeg/ffprobe are not installed"

const ID = "abcdefghijk"

interface Setup {
	dirs: WorkDirs
	musicDir: string
	indexFile: string
	/** `downloaded/<id>/` as the download stage leaves it. */
	folder: string
	/** URLs the gather stage asked the cover downloader for. */
	coverRequests: string[]
}

/**
 * Work folders holding one downloaded song: a 1-second silent audio.mp3, the provider's
 * thumbnail, extension.json (what the extension saw) and ytdlp.json.
 */
function setup(): Setup {
	const base = fs.mkdtempSync(path.join(os.tmpdir(), "stages-"))
	const dirs = makeWorkDirs(path.join(base, "work"))
	const musicDir = path.join(base, "music")
	const folder = path.join(dirs.downloaded, ID)
	fs.mkdirSync(folder)
	execFileSync(ffmpegPath,["-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono", "-t", "1", "-c:a", "libmp3lame", path.join(folder, "audio.mp3")])
	execFileSync(ffmpegPath,["-loglevel", "error", "-f", "lavfi", "-i", "color=c=red:s=64x32", "-frames:v", "1", path.join(folder, "source-thumbnail.jpg")])
	fs.writeFileSync(path.join(folder, "extension.json"), JSON.stringify({ videoId: ID, title: "stale", author: "Stale Artist" }))
	fs.writeFileSync(path.join(folder, "ytdlp.json"), JSON.stringify({
		provider: "ytdlp", title: "Stay", track: "Stay", artist: "Zedd", artists: ["Zedd"], album: "Stay Album", release_year: 2017,
	}))
	return { dirs, musicDir, indexFile: path.join(base, "musicIndex.json"), folder, coverRequests: [] }
}

const gather = (s: Setup, providers: MetadataProvider[] = [], downloadCover?: (url: string, file: string) => Promise<boolean>) =>
	createGatherStage({
		dirs: s.dirs, providers, probeDuration, tickMs: 1000, maxAttempts: 3,
		downloadCover: downloadCover ?? (async (url) => { s.coverRequests.push(url); return false }),
	}).handle(ID, s.folder)

const tag = (s: Setup) =>
	createTagStage({ dirs: s.dirs, getMusicDir: async () => s.musicDir, indexFile: s.indexFile, tickMs: 1000, maxAttempts: 3 })
		.handle(ID, path.join(s.dirs.gathered, ID))

const lower = (tags: Record<string, string>) => Object.fromEntries(Object.entries(tags).map(([k, v]) => [k.toLowerCase(), v]))
const readJsonFile = (...parts: string[]) => JSON.parse(fs.readFileSync(path.join(...parts), "utf8"))

/** A provider that returns fixed metadata, so no network is used. */
const fake = (metadata: Partial<TrackMetadata>, name = "fake"): MetadataProvider => ({
	name, provides: Object.keys(metadata) as (keyof TrackMetadata)[],
	isAvailable: () => true, lookup: async () => ({ status: "match", confidence: 1, metadata }),
})

test("gather writes tags.json and delivers the folder without touching the audio", { skip }, async () => {
	const s = setup()
	const audioBefore = fs.readFileSync(path.join(s.folder, "audio.mp3"))
	assert.deepEqual(await gather(s), { status: "done" })

	assert.equal(fs.existsSync(s.folder), false)
	const gathered = path.join(s.dirs.gathered, ID)
	assert.ok(fs.readFileSync(path.join(gathered, "audio.mp3")).equals(audioBefore))
	const track = readJsonFile(gathered, "tags.json")
	assert.equal(track.videoId, ID)
	assert.equal(track.title, "Stay")
	assert.deepEqual(track.artists, ["Zedd"])
	assert.equal(track.album, "Stay Album")
	assert.equal(track.year, "2017")
	assert.equal(track.hasLrc, false)
	// no provider cover and no extension thumbnail: the download provider's thumbnail is used
	assert.equal(track.cover, "source-thumbnail.jpg")
	assert.equal(fs.existsSync(path.join(gathered, "lyrics.lrc")), false)
})

test("gather gives up on a folder without audio", { skip }, async () => {
	const s = setup()
	fs.rmSync(path.join(s.folder, "audio.mp3"))
	assert.equal((await gather(s)).status, "giveUp")
	assert.ok(fs.existsSync(s.folder))
})

test("the cover is the first one that downloads: the providers' first, then the extension's thumbnail", { skip }, async () => {
	const s = setup()
	fs.writeFileSync(path.join(s.folder, "extension.json"), JSON.stringify({ videoId: ID, thumbnail: "https://lh3.googleusercontent.com/thumb" }))
	const asked: string[] = []
	const result = await gather(s, [fake({ coverUrl: "https://coverartarchive.org/release/x/front" })], async (url, file) => {
		asked.push(url)
		if (!url.includes("googleusercontent")) return false
		fs.copyFileSync(path.join(s.folder, "source-thumbnail.jpg"), file)
		return true
	})
	assert.deepEqual(result, { status: "done" })
	assert.deepEqual(asked, ["https://coverartarchive.org/release/x/front", "https://lh3.googleusercontent.com/thumb"])
	assert.equal(readJsonFile(s.dirs.gathered, ID, "tags.json").cover, "cover.jpg")
})

test("tag writes the tags, YOUTUBE_ID and the cover, moves the song and keeps the audit folder", { skip }, async () => {
	const s = setup()
	await gather(s)
	assert.deepEqual(await tag(s), { status: "done" })

	assert.deepEqual(fs.readdirSync(s.musicDir), ["Stay.mp3"])
	const song = path.join(s.musicDir, "Stay.mp3")
	const tags = lower(await readTags(song))
	assert.equal(tags.youtube_id, ID)
	assert.equal(tags.comment, `https://music.youtube.com/watch?v=${ID}`)
	assert.equal(tags.title, "Stay")
	assert.equal(tags.artist, "Zedd")
	assert.equal(tags.album, "Stay Album")
	assert.equal(tags.date, "2017")
	assert.equal(await getVideoId(song), ID)

	const streams = execFileSync(ffprobePath,["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", song]).toString()
	assert.ok(streams.includes("video"), "the cover stream is missing")

	// the folder left the stage: it is in done/ without any mp3
	assert.equal(fs.existsSync(path.join(s.dirs.gathered, ID)), false)
	const kept = fs.readdirSync(path.join(s.dirs.done, ID))
	assert.ok(kept.includes("tags.json") && kept.includes("extension.json") && kept.includes("ytdlp.json"))
	assert.deepEqual(kept.filter((f) => f.endsWith(".mp3")), [])
	assert.equal(readJsonFile(s.indexFile)[0].videoId, ID)
})

test("getVideoId reads YOUTUBE_ID, then the comment URL", { skip }, async () => {
	const s = setup()
	await gather(s)
	await tag(s)
	const song = path.join(s.musicDir, "Stay.mp3")

	// a file with only the comment URL (no YOUTUBE_ID)
	const onlyComment = path.join(s.musicDir, "only-comment.mp3")
	execFileSync(ffmpegPath,["-loglevel", "error", "-i", song, "-map_metadata", "-1", "-c", "copy",
		"-metadata", "comment=https://music.youtube.com/watch?v=zyxwvutsrqp", onlyComment])
	assert.equal(await getVideoId(onlyComment), "zyxwvutsrqp")

	// no id at all, and a file that is not audio
	const nothing = path.join(s.musicDir, "nothing.mp3")
	execFileSync(ffmpegPath,["-loglevel", "error", "-i", song, "-map_metadata", "-1", "-c", "copy", nothing])
	assert.equal(await getVideoId(nothing), undefined)
	assert.equal(await getVideoId(s.indexFile), undefined)
})

test("provider metadata, lyrics (USLT) and the .lrc file are written", { skip }, async () => {
	const s = setup()
	const providers = [fake({
		album: "Provider Album", year: "2014", trackNumber: 3, trackTotal: 10, discNumber: 1,
		genres: ["Pop"], isrc: "GBUM71308833", lyrics: "line one\nline two",
		syncedLyrics: "[00:01.00] line one\n[00:02.00] line two", ids: { musicbrainzRecording: "rec-id" },
	})]
	assert.deepEqual(await gather(s, providers), { status: "done" })
	const track = readJsonFile(s.dirs.gathered, ID, "tags.json")
	assert.equal(track.album, "Provider Album")
	assert.equal(track.hasLrc, true)
	assert.equal(track.sources.album, "fake")
	// what the provider answered is kept in a file named after it
	const answer = readJsonFile(s.dirs.gathered, ID, "metadata", "fake.json")
	assert.equal(answer.provider, "fake")
	assert.equal(answer.accepted, true)
	assert.equal(answer.status, "match")
	assert.equal(answer.metadata.album, "Provider Album")
	assert.deepEqual(await tag(s), { status: "done" })

	const tags = lower(await readTags(path.join(s.musicDir, "Stay.mp3")))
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

	assert.equal(fs.readFileSync(path.join(s.musicDir, "Stay.lrc"), "utf8"), "[00:01.00] line one\n[00:02.00] line two")
	assert.equal(readJsonFile(s.indexFile)[0].hasLrc, true)
})

test("no .lrc is written without timed lyrics, and a throwing provider does not fail the song", { skip }, async () => {
	const s = setup()
	const broken: MetadataProvider = {
		name: "broken", provides: ["album"], isAvailable: () => true,
		lookup: async () => { throw new Error("boom") },
	}
	assert.deepEqual(await gather(s, [broken, fake({ lyrics: "only plain" })]), { status: "done" })
	const failed = readJsonFile(s.dirs.gathered, ID, "metadata", "broken.json")
	assert.equal(failed.accepted, false)
	assert.equal(failed.status, "error")
	assert.match(failed.reason, /boom/)
	assert.deepEqual(await tag(s), { status: "done" })
	assert.deepEqual(fs.readdirSync(s.musicDir), ["Stay.mp3"])
	const tags = lower(await readTags(path.join(s.musicDir, "Stay.mp3")))
	assert.equal(tags.album, "Stay Album") // the parser's own value is the fallback
})

test("a corrupted mp3 fails the tag stage and stays in gathered/, untouched", { skip }, async () => {
	const s = setup()
	await gather(s)
	const audio = path.join(s.dirs.gathered, ID, "audio.mp3")
	fs.writeFileSync(audio, "this is not an mp3")
	await assert.rejects(tag(s)) // the runner counts a throw as a failed attempt
	assert.equal(fs.readFileSync(audio, "utf8"), "this is not an mp3")
	assert.deepEqual(fs.readdirSync(path.join(s.dirs.gathered, ID)).filter((f) => f.startsWith("tagg")), [])
	assert.equal(fs.existsSync(s.musicDir) ? fs.readdirSync(s.musicDir).length : 0, 0)
})

test("tag gives up without tags.json, and finishes a song an interrupted run already moved", { skip }, async () => {
	const s = setup()
	await gather(s)
	const gathered = path.join(s.dirs.gathered, ID)
	const trackJson = fs.readFileSync(path.join(gathered, "tags.json"), "utf8")
	fs.rmSync(path.join(gathered, "tags.json"))
	assert.equal((await tag(s)).status, "giveUp")

	// tagged and moved, but the folder never reached done/ (as after a crash)
	fs.writeFileSync(path.join(gathered, "tags.json"), trackJson)
	assert.deepEqual(await tag(s), { status: "done" })
	fs.renameSync(path.join(s.dirs.done, ID), gathered)
	assert.deepEqual(await tag(s), { status: "done" })
	assert.deepEqual(fs.readdirSync(s.musicDir), ["Stay.mp3"])
	assert.ok(fs.existsSync(path.join(s.dirs.done, ID)))
})
