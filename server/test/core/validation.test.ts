import { test } from "node:test"
import assert from "node:assert/strict"
import { isAllowedThumbnail, isValidVideoId } from "../../src/core/validation.js"

test("isAllowedThumbnail accepts the Google/YouTube hosts and the provider cover hosts (https only)", () => {
	for (const url of [
		"https://i.ytimg.com/vi/x/hqdefault.jpg",
		"https://yt3.googleusercontent.com/abc=w544",
		"https://lh3.ggpht.com/abc",
		"https://coverartarchive.org/release/abc/front",
		"https://archive.org/download/mbid-abc/mbid-abc-1.jpg",
		"https://ia800000.us.archive.org/1/items/mbid-abc/mbid-abc-1.jpg",
		"https://is1-ssl.mzstatic.com/image/thumb/Music/x/600x600bb.jpg",
		"https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg",
	]) {
		assert.equal(isAllowedThumbnail(url), true, url)
	}
})

test("isAllowedThumbnail rejects http, other hosts, look-alike hosts and non-strings", () => {
	for (const url of [
		"http://i.ytimg.com/vi/x/hqdefault.jpg",
		"https://example.com/cover.jpg",
		"https://mzstatic.com.evil.com/cover.jpg",
		"https://evilcoverartarchive.org/cover.jpg",
		"https://notarchive.org/cover.jpg",
		"https://evildzcdn.net/cover.jpg",
		"not a url",
		"file:///etc/passwd",
	]) {
		assert.equal(isAllowedThumbnail(url), false, url)
	}
	assert.equal(isAllowedThumbnail(undefined), false)
	assert.equal(isAllowedThumbnail(42), false)
})

test("isValidVideoId", () => {
	assert.equal(isValidVideoId("pB-5XG-DbAA"), true)
	assert.equal(isValidVideoId("short"), false)
	assert.equal(isValidVideoId("has space!!"), false)
	assert.equal(isValidVideoId(undefined), false)
})
