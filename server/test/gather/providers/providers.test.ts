/** Each provider is tested alone, against responses recorded from the real services (server/test/responses/). */
import { test, describe, afterEach } from "node:test"
import assert from "node:assert/strict"
import { fixture, stubFetch } from "../../support.js"
import { disableThrottles } from "../../../src/gather/providers/http.js"
import musicbrainz from "../../../src/gather/providers/musicbrainz.js"
import itunes from "../../../src/gather/providers/itunes.js"
import deezer from "../../../src/gather/providers/deezer.js"
import lrclib from "../../../src/gather/providers/lrclib.js"
import ytdlpInfo from "../../../src/gather/providers/ytdlpInfo.js"
import type { TrackQuery } from "../../../src/gather/providers/types.js"

const query: TrackQuery = { videoId: "pB-5XG-DbAA", title: "Stay With Me", artist: "Sam Smith", durationSec: 172, kind: "video" }
const signal = () => new AbortController().signal

// Every provider was imported above, so every throttle exists; the responses are recorded, not real
disableThrottles()

let restore: (() => void) | undefined
afterEach(() => { restore?.(); restore = undefined })
const stub = (handler: Parameters<typeof stubFetch>[0]) => {
	const stubbed = stubFetch(handler)
	restore = stubbed.restore
	return stubbed.requests
}

describe("musicbrainz", () => {
	const previous = process.env.MUSICBRAINZ_CONTACT
	process.env.MUSICBRAINZ_CONTACT = "tests@example.invalid"

	test("is unavailable without MUSICBRAINZ_CONTACT", () => {
		delete process.env.MUSICBRAINZ_CONTACT
		assert.equal(musicbrainz.isAvailable(), false)
		process.env.MUSICBRAINZ_CONTACT = "tests@example.invalid"
		assert.equal(musicbrainz.isAvailable(), true)
	})
	test("sends the escaped query and a User-Agent with the contact", async () => {
		const requests = stub(() => [200, { recordings: [] }])
		await musicbrainz.lookup({ ...query, title: "Lose (You) + Me", album: 'The "Best"' }, signal())
		const url = requests[0].url
		assert.equal(url.origin + url.pathname, "https://musicbrainz.org/ws/2/recording")
		assert.equal(url.searchParams.get("query"),
			'recording:"Lose \\(You\\) \\+ Me" AND artist:"Sam Smith" AND release:"The \\"Best\\"" AND status:official')
		assert.equal(url.searchParams.get("fmt"), "json")
		assert.match(requests[0].headers["User-Agent"], /^YoutubeBackup\/1\.0 \( tests@example\.invalid \)$/)
	})
	test("the unfiltered real response has no studio recording: live, DJ-mix, video and bootleg are skipped", async () => {
		stub(() => [200, fixture("musicbrainz-search.json")])
		assert.deepEqual(await musicbrainz.lookup(query, signal()), { status: "no-match" })
	})
	test("the filtered real response: skips the video and the (Re-Record)s, picks the studio recording", async () => {
		stub(() => [200, fixture("musicbrainz-search-filtered.json")])
		const result = await musicbrainz.lookup(query, signal())
		assert.equal(result.status, "match")
		if (result.status !== "match") return
		const recordings = (fixture("musicbrainz-search-filtered.json") as { recordings: { id: string; title: string; length: number; releases: { id: string }[] }[] }).recordings
		const expected = recordings.find((r) => r.title === "Stay With Me" && r.length === 174000)!
		assert.equal(result.metadata.ids?.musicbrainzRecording, expected.id)
		assert.equal(result.metadata.ids?.musicbrainzRelease, expected.releases[0].id)
		assert.equal(result.metadata.album, "In The Lonely Hour (10th Anniversary Edition / Deluxe)")
		assert.equal(result.metadata.year, "2024")
		assert.equal(result.metadata.coverUrl, `https://coverartarchive.org/release/${expected.releases[0].id}/front`)
		assert.ok(result.confidence >= 0.85)
	})
	test("a remix is not matched to the original, also after the retry without brackets", async () => {
		const requests = stub(() => [200, {
			recordings: [{
				id: "r1", title: "Triumph", length: 200000, "artist-credit": [{ name: "Bishop Briggs" }],
				releases: [{ id: "rel1", title: "Church of Scars", status: "Official", date: "2018-03-23", "release-group": { "primary-type": "Album" } }],
			}],
		}])
		const result = await musicbrainz.lookup({ title: "Triumph (DJ Cat Bachata Remix)", artist: "Bishop Briggs", videoId: "N_p6WbnKhhY", kind: "video" }, signal())
		assert.deepEqual(result, { status: "no-match" })
		assert.equal(requests.length, 2)
		assert.match(requests[1].url.searchParams.get("query")!, /^recording:"Triumph" AND/)
	})
	test("reads track, disc, genres and the album artist from a release", async () => {
		stub(() => [200, {
			recordings: [{
				id: "r1", title: "Wild", length: 200000, "first-release-date": "2019-04-05", isrcs: ["USUM71900001"],
				tags: [{ count: 1, name: "rock" }, { count: 5, name: "pop" }],
				"artist-credit": [{ name: "Bishop Briggs" }],
				releases: [{
					id: "rel1", title: "Church of Scars", status: "Official", date: "2018-03-23",
					"artist-credit": [{ name: "Bishop Briggs" }], "release-group": { "primary-type": "Album" },
					media: [{ position: 2, "track-count": 12, track: [{ number: "7", title: "Wild" }] }],
				}],
			}],
		}])
		const result = await musicbrainz.lookup({ ...query, title: "Wild", artist: "Bishop Briggs", durationSec: 200 }, signal())
		assert.equal(result.status, "match")
		if (result.status !== "match") return
		assert.deepEqual(result.metadata, {
			album: "Church of Scars", albumArtist: "Bishop Briggs", year: "2019", isrc: "USUM71900001",
			trackNumber: 7, trackTotal: 12, discNumber: 2, genres: ["pop", "rock"],
			ids: { musicbrainzRecording: "r1", musicbrainzRelease: "rel1" },
			coverUrl: "https://coverartarchive.org/release/rel1/front",
		})
	})
	test("reports HTTP errors and does nothing without an artist", async () => {
		const requests = stub(() => [503, {}])
		assert.deepEqual(await musicbrainz.lookup(query, signal()), { status: "error", reason: "HTTP 503" })
		requests.length = 0
		assert.deepEqual(await musicbrainz.lookup({ ...query, artist: undefined }, signal()), { status: "no-match" })
		assert.equal(requests.length, 0)
		if (previous === undefined) delete process.env.MUSICBRAINZ_CONTACT
		else process.env.MUSICBRAINZ_CONTACT = previous
	})
})

describe("itunes", () => {
	test("sends the search and picks the album track from the real response", async () => {
		const requests = stub(() => [200, fixture("itunes-search.json")])
		const result = await itunes.lookup(query, signal())
		const url = requests[0].url
		assert.equal(url.origin + url.pathname, "https://itunes.apple.com/search")
		assert.equal(url.searchParams.get("term"), "Sam Smith Stay With Me")
		assert.equal(url.searchParams.get("country"), "US")
		assert.equal(url.searchParams.get("entity"), "song")
		assert.equal(result.status, "match")
		if (result.status !== "match") return
		assert.deepEqual(result.metadata, {
			album: "In the Lonely Hour", year: "2014", trackNumber: 3, trackTotal: 10, discNumber: 1, genres: ["Pop"],
			coverUrl: "https://is1-ssl.mzstatic.com/image/thumb/Music115/v4/80/74/b6/8074b6bc-387f-6cc9-5ede-92b76396ad5f/13UAEIM58958.rgb.jpg/600x600bb.jpg",
			ids: { itunesTrack: "1440814425" },
		})
		assert.equal(result.confidence, 1)
	})
	test("uses ITUNES_COUNTRY", async () => {
		process.env.ITUNES_COUNTRY = "BR"
		try {
			const requests = stub(() => [200, { resultCount: 0, results: [] }])
			await itunes.lookup(query, signal())
			assert.equal(requests[0].url.searchParams.get("country"), "BR")
		} finally {
			delete process.env.ITUNES_COUNTRY
		}
	})
	test("a different song is no match; an error is reported", async () => {
		stub(() => [200, fixture("itunes-search.json")])
		assert.deepEqual(await itunes.lookup({ ...query, artist: "Someone Else" }, signal()), { status: "no-match" })
		restore?.()
		stub(() => [429, {}])
		assert.deepEqual(await itunes.lookup(query, signal()), { status: "error", reason: "HTTP 429" })
	})
	test("bad JSON is an error, never a throw", async () => {
		const original = globalThis.fetch
		globalThis.fetch = async () => new Response("<html>not json</html>", { status: 200 })
		restore = () => { globalThis.fetch = original }
		const result = await itunes.lookup(query, signal())
		assert.equal(result.status, "error")
	})
})

describe("deezer", () => {
	test("picks the studio hit from the real search and enriches it from /track/<id>", async () => {
		const requests = stub((url) => url.pathname === "/search" ? [200, fixture("deezer-search.json")] : [200, fixture("deezer-track.json")])
		const result = await deezer.lookup(query, signal())
		assert.equal(requests[0].url.searchParams.get("q"), "Sam Smith Stay With Me")
		assert.equal(requests[1].url.pathname, "/track/111780376")
		assert.equal(result.status, "match")
		if (result.status !== "match") return
		assert.deepEqual(result.metadata, {
			album: "In The Lonely Hour (Drowning Shadows Edition)", isrc: "GBUM71308833", trackNumber: 3, discNumber: 1, year: "2015",
			coverUrl: "https://cdn-images.dzcdn.net/images/cover/231c66c0ed260c708163eff3bb8458da/1000x1000-000000-80-0-0.jpg",
			ids: { deezer: "111780376" },
		})
	})
	test("keeps the search data when /track/<id> fails", async () => {
		stub((url) => url.pathname === "/search" ? [200, fixture("deezer-search.json")] : [500, {}])
		const result = await deezer.lookup(query, signal())
		assert.equal(result.status, "match")
		if (result.status !== "match") return
		assert.equal(result.metadata.isrc, "GBUM71308833")
		assert.equal(result.metadata.trackNumber, undefined)
	})
	test("an empty search is no match (after one retry only if the title has brackets)", async () => {
		const requests = stub(() => [200, { data: [], total: 0 }])
		assert.deepEqual(await deezer.lookup(query, signal()), { status: "no-match" })
		assert.equal(requests.length, 1)
	})
	test("live versions in the real response are never chosen for a studio query", async () => {
		stub((url) => url.pathname === "/search" ? [200, fixture("deezer-search.json")] : [200, fixture("deezer-track.json")])
		const result = await deezer.lookup(query, signal())
		assert.ok(result.status === "match" && result.metadata.ids?.deezer === "111780376")
	})
})

describe("lrclib", () => {
	const withAlbum: TrackQuery = { ...query, known: { album: "In the Lonely Hour" } }

	test("returns plain and timed lyrics from the real response shape", async () => {
		const requests = stub(() => [200, fixture("lrclib-get.json")])
		const result = await lrclib.lookup(withAlbum, signal())
		const url = requests[0].url
		assert.equal(url.pathname, "/api/get")
		assert.equal(url.searchParams.get("track_name"), "Stay With Me")
		assert.equal(url.searchParams.get("artist_name"), "Sam Smith")
		assert.equal(url.searchParams.get("album_name"), "In the Lonely Hour")
		assert.equal(url.searchParams.get("duration"), "172")
		assert.equal(result.status, "match")
		if (result.status !== "match") return
		assert.equal(result.metadata.lyrics, "placeholder first line\n\nplaceholder second line")
		assert.match(result.metadata.syncedLyrics!, /^\[00:10\.91\] placeholder first line\n/)
	})
	test("needs the album and the duration: without them it makes no request", async () => {
		const requests = stub(() => [200, fixture("lrclib-get.json")])
		assert.deepEqual(await lrclib.lookup(query, signal()), { status: "no-match" })
		assert.deepEqual(await lrclib.lookup({ ...withAlbum, durationSec: undefined }, signal()), { status: "no-match" })
		assert.equal(requests.length, 0)
	})
	test("a topic release's own album is enough", async () => {
		const requests = stub(() => [200, fixture("lrclib-get.json")])
		await lrclib.lookup({ ...query, album: "In the Lonely Hour" }, signal())
		assert.equal(requests[0].url.searchParams.get("album_name"), "In the Lonely Hour")
	})
	test("the real 404 is no match", async () => {
		stub(() => [404, fixture("lrclib-notfound.json")])
		assert.deepEqual(await lrclib.lookup(withAlbum, signal()), { status: "no-match" })
	})
	test("an instrumental or another song gets no lyrics", async () => {
		const recorded = fixture("lrclib-get.json") as Record<string, unknown>
		stub(() => [200, { ...recorded, instrumental: true }])
		assert.deepEqual(await lrclib.lookup(withAlbum, signal()), { status: "no-match" })
		restore?.()
		stub(() => [200, { ...recorded, trackName: "Another Song" }])
		assert.deepEqual(await lrclib.lookup(withAlbum, signal()), { status: "no-match" })
	})
	test("only plain lyrics: no syncedLyrics key", async () => {
		const recorded = fixture("lrclib-get.json") as Record<string, unknown>
		stub(() => [200, { ...recorded, syncedLyrics: null }])
		const result = await lrclib.lookup(withAlbum, signal())
		assert.ok(result.status === "match" && "lyrics" in result.metadata && !("syncedLyrics" in result.metadata))
	})
	test("reports a server error", async () => {
		stub(() => [500, {}])
		assert.deepEqual(await lrclib.lookup(withAlbum, signal()), { status: "error", reason: "HTTP 500" })
	})
})

describe("ytdlpInfo", () => {
	test("returns the parser's album and year, nothing else, with no network", async () => {
		const requests = stub(() => [500, {}])
		const result = await ytdlpInfo.lookup({ ...query, baseline: { album: "Pasión", year: "2012" } }, signal())
		assert.deepEqual(result, { status: "match", confidence: 1, metadata: { album: "Pasión", year: "2012" } })
		assert.equal(requests.length, 0)
	})
	test("no baseline is no match", async () => {
		assert.deepEqual(await ytdlpInfo.lookup(query, signal()), { status: "no-match" })
	})
})
