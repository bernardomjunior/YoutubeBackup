import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { judge, jaroWinkler, normalize, stringScore, versionWords, type Candidate, type QueryLike } from "../../src/gather/similarity.js"

const query: QueryLike = { title: "Stay With Me", artist: "Sam Smith", durationSec: 172, kind: "release" }
const candidate = (extra: Partial<Candidate> = {}): Candidate =>
	({ title: "Stay With Me", artists: ["Sam Smith"], durationSec: 172, ...extra })

describe("normalize", () => {
	test("removes accents, case, punctuation and feat. parts; & becomes and", () => {
		assert.equal(normalize("Épitáfio!"), "epitafio")
		assert.equal(normalize("Rock & Roll"), "rock and roll")
		assert.equal(normalize("Lucky (feat. Colbie Caillat)"), "lucky")
		assert.equal(normalize("Lucky [ft. Colbie Caillat]"), "lucky")
		assert.equal(normalize("Lucky ft. Colbie Caillat"), "lucky")
		assert.equal(normalize("  Too   many   spaces "), "too many spaces")
	})
})

describe("stringScore", () => {
	test("equal strings score 1, unrelated ones low", () => {
		assert.equal(stringScore("Stay", "stay"), 1)
		assert.ok(stringScore("Stay With Me", "Completely Different") < 0.6)
	})
	test("P!nk and Pink are close (Jaro-Winkler)", () => {
		assert.ok(stringScore("P!nk", "Pink") >= 0.85)
	})
	test("reordered words match (token score)", () => {
		assert.equal(stringScore("Me With Stay", "Stay With Me"), 1)
	})
	test("an empty string never matches", () => {
		assert.equal(stringScore("", "Stay"), 0)
		assert.equal(jaroWinkler("", ""), 0)
	})
})

describe("versionWords", () => {
	test("finds version words", () => {
		assert.deepEqual([...versionWords("Triumph (DJ Cat Bachata Remix)")], ["remix"])
		assert.deepEqual([...versionWords("Stay - Live at Abbey Road")], ["live"])
		assert.deepEqual([...versionWords("Stay With Me (Re-Record)")], ["rerecord"])
		assert.deepEqual([...versionWords("Stay With Me")], [])
	})
})

describe("judge", () => {
	test("accepts the same song", () => {
		const verdict = judge(query, candidate())
		assert.ok(verdict.accepted && verdict.confidence === 1)
	})
	test("rejects a remix for the original, and the original for a remix", () => {
		const remix = { ...query, title: "Triumph (DJ Cat Bachata Remix)", artist: "Bishop Briggs" }
		assert.equal(judge({ ...query, title: "Triumph", artist: "Bishop Briggs" }, candidate({ title: "Triumph (DJ Cat Bachata Remix)", artists: ["Bishop Briggs"] })).accepted, false)
		assert.equal(judge(remix, candidate({ title: "Triumph", artists: ["Bishop Briggs"] })).accepted, false)
		assert.equal(judge(remix, candidate({ title: "Triumph (DJ Cat Bachata Remix)", artists: ["Bishop Briggs"] })).accepted, true)
	})
	test("version words in extra text count (a 'live' disambiguation)", () => {
		assert.equal(judge(query, candidate({ versionText: "live, 2024-08-02: Royal Albert Hall" })).accepted, false)
	})
	test("P!nk matches Pink; another artist does not", () => {
		assert.equal(judge({ ...query, artist: "P!nk" }, candidate({ artists: ["Pink"] })).accepted, true)
		assert.equal(judge(query, candidate({ artists: ["Someone Else"] })).accepted, false)
	})
	test("the best of several candidate artists is used", () => {
		assert.equal(judge(query, candidate({ artists: ["Mary J. Blige", "Sam Smith"] })).accepted, true)
	})
	test("a (feat. X) group on either side is ignored", () => {
		assert.equal(judge(query, candidate({ title: "Stay With Me (feat. Mary J. Blige)" })).accepted, true)
	})
	test("a different title is rejected", () => {
		assert.equal(judge(query, candidate({ title: "I'm Not The Only One" })).accepted, false)
	})
	test("no query artist: nothing can be verified, so no match", () => {
		assert.equal(judge({ ...query, artist: undefined }, candidate()).accepted, false)
	})
	test("release: a duration more than 5 s off is rejected", () => {
		assert.equal(judge(query, candidate({ durationSec: 177 })).accepted, true)
		assert.equal(judge(query, candidate({ durationSec: 178 })).accepted, false)
	})
	test("video: a duration more than 30 s off only lowers the score", () => {
		const video: QueryLike = { ...query, kind: "video", durationSec: 414 }
		const verdict = judge(video, candidate({ durationSec: 227 }))
		assert.ok(verdict.accepted && verdict.confidence < 1 && verdict.confidence >= 0.85)
		assert.equal(judge(video, candidate({ durationSec: 227 }), 0.95).accepted, false)
	})
	test("the album gives a small bonus but never a match on its own", () => {
		const withAlbum = { ...query, album: "In the Lonely Hour" }
		assert.equal(judge(withAlbum, candidate({ album: "In the Lonely Hour" })).accepted, true)
		assert.equal(judge(withAlbum, candidate({ title: "Other Song", album: "In the Lonely Hour" })).accepted, false)
	})
	test("METADATA_MIN_CONFIDENCE raises the bar", () => {
		const previous = process.env.METADATA_MIN_CONFIDENCE
		process.env.METADATA_MIN_CONFIDENCE = "1"
		try {
			assert.equal(judge({ ...query, artist: "P!nk" }, candidate({ artists: ["Pink"] })).accepted, false)
		} finally {
			if (previous === undefined) delete process.env.METADATA_MIN_CONFIDENCE
			else process.env.METADATA_MIN_CONFIDENCE = previous
		}
	})
})
