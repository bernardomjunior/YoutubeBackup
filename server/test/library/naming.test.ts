import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { fitName, planMove, type NewSong } from "../../src/library/naming.js"
import type { IndexEntry } from "../../src/library/musicIndex.js"

let counter = 0
/** An index entry; each call gets its own 11-character video id unless one is given. */
function entry(fileName: string, title: string, artist?: string, extra: Partial<IndexEntry> = {}): IndexEntry {
	return { videoId: `id${String(++counter).padStart(9, "0")}`, fileName, title, artist, ...extra }
}
const song = (title: string, artist?: string, extra: Partial<NewSong> = {}): NewSong =>
	({ videoId: "newSong0001", title, artist, ...extra })

describe("fitName", () => {
	test("removes illegal characters and collapses spaces", () => {
		assert.equal(fitName('A/B\\C:D*E?F"G<H>I|J'), "ABCDEFGHIJ")
		assert.equal(fitName("Too   many \t spaces\u0000"), "Too many spaces")
	})
	test("strips leading dots and trailing spaces and dots", () => {
		assert.equal(fitName("..Hidden song. . "), "Hidden song")
	})
	test("a Windows device name gets '_' after it, alone or before a dot", () => {
		assert.equal(fitName("Con"), "Con_")
		assert.equal(fitName("nul"), "nul_")
		assert.equal(fitName("COM1"), "COM1_")
		assert.equal(fitName("Aux.Live"), "Aux_.Live")
		assert.equal(fitName("Con", "Artist"), "Con (Artist)")
		assert.equal(fitName("Console"), "Console")
		assert.equal(fitName("COM10"), "COM10")
	})
	test("uses 'Unknown title' when nothing is left, never the video id", () => {
		assert.equal(fitName("///"), "Unknown title")
		assert.equal(fitName(""), "Unknown title")
	})
	test("keeps a title of exactly 100 characters", () => {
		const title = "a".repeat(100)
		assert.equal(fitName(title), title)
	})
	test("cuts a longer title to 98 characters plus '..'", () => {
		const name = fitName("a".repeat(150))
		assert.equal(name, `${"a".repeat(98)}..`)
		assert.equal(name.length, 100)
	})
	test("suffixes are not counted in the 100 characters", () => {
		const name = fitName("a".repeat(150), "Some Artist", "2011", 3)
		assert.equal(name, `${"a".repeat(98)}.. (Some Artist) (2011) (3)`)
		assert.ok(name.length > 100)
	})
	test("artist and hint are capped at 30 characters", () => {
		assert.equal(fitName("T", "x".repeat(50), "y".repeat(50)), `T (${"x".repeat(30)}) (${"y".repeat(30)})`)
	})
	test("an artist or hint that is empty after sanitizing is left out", () => {
		assert.equal(fitName("T", "///", "  "), "T")
	})
	test("a counter below 2 is not written", () => {
		assert.equal(fitName("T", undefined, undefined, 1), "T")
		assert.equal(fitName("T", undefined, undefined, 2), "T (2)")
	})
	test("the whole name stays within 250 bytes (long non-Latin text)", () => {
		const name = fitName("日".repeat(100), "芸".repeat(30), "年".repeat(30), 2)
		assert.ok(Buffer.byteLength(name) <= 250, `${Buffer.byteLength(name)} bytes`)
		assert.ok(name.includes(".. ("), "the title is cut and still ends with ..")
		assert.ok(name.endsWith(`(${"年".repeat(30)}) (2)`), "the suffixes are kept whole")
	})
})

describe("planMove", () => {
	test("a free title is moved with the plain name", () => {
		assert.deepEqual(planMove(song("Stay", "A"), [], []), { action: "move", fileName: "Stay.mp3", rename: undefined })
	})
	test("the same video id is skipped", () => {
		const existing = entry("Stay.mp3", "Stay", "A", { videoId: "newSong0001" })
		assert.deepEqual(planMove(song("Stay", "A"), [existing], ["Stay.mp3"]), { action: "skip-duplicate" })
	})
	test("video ids are compared exactly (case sensitive)", () => {
		const existing = entry("Other.mp3", "Other", "A", { videoId: "NEWSONG0001" })
		assert.equal(planMove(song("Stay", "A"), [existing], ["Other.mp3"]).action, "move")
	})
	test("another artist with the same title: both get their artist", () => {
		const existing = entry("Stay.mp3", "Stay", "A")
		const plan = planMove(song("Stay", "B"), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (B).mp3", rename: { entry: existing, to: "Stay (A).mp3" } })
	})
	test("if the plain name was split earlier it is not reused", () => {
		const split = entry("Stay (A).mp3", "Stay", "A")
		const plan = planMove(song("Stay", "B"), [split], ["Stay (A).mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (B).mp3", rename: undefined })
	})
	test("same artist: a version marker is the first hint, on both files", () => {
		const existing = entry("Stay.mp3", "Stay", "A", { versionTag: "Explicit", album: "X" })
		const plan = planMove(song("Stay", "A", { versionTag: "Clean", album: "Y" }), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, {
			action: "move", fileName: "Stay (A) (Clean).mp3",
			rename: { entry: existing, to: "Stay (A) (Explicit).mp3" },
		})
	})
	test("same artist: the album is the hint when there is no version marker", () => {
		const existing = entry("Stay.mp3", "Stay", "A", { album: "X", year: "2001" })
		const plan = planMove(song("Stay", "A", { album: "Y", year: "2002" }), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, {
			action: "move", fileName: "Stay (A) (Y).mp3", rename: { entry: existing, to: "Stay (A) (X).mp3" },
		})
	})
	test("same artist: the year is the last hint", () => {
		const existing = entry("Stay.mp3", "Stay", "A", { year: "2001" })
		const plan = planMove(song("Stay", "A", { year: "2002" }), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, {
			action: "move", fileName: "Stay (A) (2002).mp3", rename: { entry: existing, to: "Stay (A) (2001).mp3" },
		})
	})
	test("a hint must be known for both songs and different", () => {
		const existing = entry("Stay.mp3", "Stay", "A", { versionTag: "Explicit", album: "X", year: "2001" })
		// version tag unknown for the new song, album equal: the year is used
		const plan = planMove(song("Stay", "A", { album: "x", year: "2002" }), [existing], ["Stay.mp3"])
		assert.equal(plan.action === "move" && plan.fileName, "Stay (A) (2002).mp3")
	})
	test("unknown artist: the hint goes without an artist", () => {
		const existing = entry("Stay.mp3", "Stay", undefined, { year: "2001" })
		const plan = planMove(song("Stay", undefined, { year: "2002" }), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, {
			action: "move", fileName: "Stay (2002).mp3", rename: { entry: existing, to: "Stay (2001).mp3" },
		})
	})
	test("an already split file keeps its name when the hint is used", () => {
		const existing = entry("Stay (A).mp3", "Stay", "A", { album: "X" })
		const plan = planMove(song("Stay", "A", { album: "Y" }), [existing], ["Stay (A).mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (A) (Y).mp3", rename: undefined })
	})
	test("no hint: the existing file keeps its name and the new one gets a counter", () => {
		const existing = entry("Stay.mp3", "Stay", "A")
		const plan = planMove(song("Stay", "A"), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (A) (2).mp3", rename: undefined })
		const second = entry("Stay (A) (2).mp3", "Stay", "A")
		const third = planMove(song("Stay", "A"), [existing, second], ["Stay.mp3", "Stay (A) (2).mp3"])
		assert.deepEqual(third, { action: "move", fileName: "Stay (A) (3).mp3", rename: undefined })
	})
	test("no hint and unknown artist: the counter has no artist", () => {
		const existing = entry("Stay.mp3", "Stay")
		const plan = planMove(song("Stay"), [existing], ["Stay.mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (2).mp3", rename: undefined })
	})
	test("names are compared in lowercase", () => {
		const existing = entry("stay.mp3", "stay", "A")
		const plan = planMove(song("Stay", "B"), [existing], ["stay.mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (B).mp3", rename: { entry: existing, to: "Stay (A).mp3" } })
	})
	test("a file put there by hand counts as taken and is never renamed", () => {
		assert.deepEqual(planMove(song("Stay", "B"), [], ["Stay.mp3"]), { action: "move", fileName: "Stay (B).mp3", rename: undefined })
		assert.deepEqual(planMove(song("Stay"), [], ["Stay.mp3"]), { action: "move", fileName: "Stay (2).mp3", rename: undefined })
		assert.deepEqual(planMove(song("Stay", "B"), [], ["stay.MP3"]), { action: "move", fileName: "Stay (B).mp3", rename: undefined })
	})
	test("never picks a name that is already taken", () => {
		const existing = entry("Stay.mp3", "Stay", "A")
		const plan = planMove(song("Stay", "B"), [existing], ["Stay.mp3", "Stay (B).mp3"])
		assert.deepEqual(plan, { action: "move", fileName: "Stay (B) (2).mp3", rename: undefined })
	})
	test("a stray .lrc in the folder does not make a name taken (only mp3 files do)", () => {
		assert.deepEqual(planMove(song("Stay", "A"), [], ["Stay.lrc"]), { action: "move", fileName: "Stay.mp3", rename: undefined })
	})
})
