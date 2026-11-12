import { test } from "node:test"
import assert from "node:assert/strict"
import { getDownloadProviders } from "../../../src/download/providers/index.js"
import { failureReason, toSourceInfo } from "../../../src/download/providers/ytdlp.js"

test("toSourceInfo keeps only the neutral fields of yt-dlp's info json", () => {
	assert.deepEqual(toSourceInfo({
		id: "abcdefghijk", title: "Stay", channel: "Zedd - Topic", uploader: "Zedd", artist: "Zedd, Alessia Cara",
		artists: ["Zedd", "Alessia Cara", 7, ""], album: "Stay", track: "Stay", release_year: 2017,
		upload_date: "20170223", duration: 210, formats: [{ url: "https://example.invalid" }], view_count: 1,
	}), {
		title: "Stay", channel: "Zedd - Topic", uploader: "Zedd", artist: "Zedd, Alessia Cara",
		artists: ["Zedd", "Alessia Cara"], album: "Stay", track: "Stay", release_year: 2017,
		upload_date: "20170223", duration: 210,
	})
	// wrong types and empty values are dropped, not passed on
	assert.deepEqual(toSourceInfo({ title: 5, artists: "Zedd", duration: "210", album: "" }), {})
})

test("failureReason prefers yt-dlp's own ERROR lines over the command line", () => {
	const error = Object.assign(new Error("Command failed: yt-dlp -f ba/b ..."), {
		stderr: "WARNING: no js runtime\nERROR: [youtube] zzzzzzzzzzz: Video unavailable\n",
	})
	assert.equal(failureReason(error), "ERROR: [youtube] zzzzzzzzzzz: Video unavailable")
	assert.match(failureReason(new Error("spawn yt-dlp ENOENT")), /ENOENT/)
	assert.match(failureReason(Object.assign(new Error("aborted"), { killed: true })), /^yt-dlp was stopped \(timeout\)/)
})

test("DOWNLOAD_PROVIDERS selects the providers; unknown names are skipped", () => {
	const previous = process.env.DOWNLOAD_PROVIDERS
	try {
		delete process.env.DOWNLOAD_PROVIDERS
		assert.deepEqual(getDownloadProviders().map((p) => p.name), ["ytdlp"])
		process.env.DOWNLOAD_PROVIDERS = "nothing, YTDLP, ytdlp"
		assert.deepEqual(getDownloadProviders().map((p) => p.name), ["ytdlp"])
		process.env.DOWNLOAD_PROVIDERS = "nothing"
		assert.deepEqual(getDownloadProviders(), [])
	} finally {
		if (previous === undefined) delete process.env.DOWNLOAD_PROVIDERS
		else process.env.DOWNLOAD_PROVIDERS = previous
	}
})
