import { test, describe } from "node:test"
import assert from "node:assert/strict"
import { resolveMetadata } from "../../src/gather/metadataResolver.js"
import { getProviders } from "../../src/gather/providers/index.js"
import type { MetadataProvider, ProviderResult, TrackMetadata, TrackQuery } from "../../src/gather/providers/types.js"

const query: TrackQuery = { videoId: "pB-5XG-DbAA", title: "Stay With Me", artist: "Sam Smith", durationSec: 172, kind: "video" }

interface FakeOptions { available?: boolean; confidence?: number; result?: ProviderResult; onCall?: (q: TrackQuery, signal: AbortSignal) => Promise<ProviderResult> | void }
/** A fake provider that records how often it was called. */
function fake(name: string, provides: (keyof TrackMetadata)[], metadata: Partial<TrackMetadata>, options: FakeOptions = {}) {
	const calls: TrackQuery[] = []
	const provider: MetadataProvider = {
		name, provides, isAvailable: () => options.available ?? true,
		async lookup(q, signal) {
			calls.push(q)
			const custom = await options.onCall?.(q, signal)
			return custom ?? options.result ?? { status: "match", confidence: options.confidence ?? 1, metadata }
		},
	}
	return { provider, calls }
}

/** Waits for the abort signal. A timer keeps the test process alive (AbortSignal.timeout does not). */
function untilAborted(signal: AbortSignal): Promise<ProviderResult> {
	return new Promise((resolve) => {
		const keepAlive = setInterval(() => { }, 10)
		signal.addEventListener("abort", () => {
			clearInterval(keepAlive)
			resolve({ status: "error", reason: "timeout" })
		})
	})
}

describe("resolveMetadata", () => {
	test("the first match fills what it has; later providers only fill the gaps", async () => {
		const first = fake("first", ["album", "year"], { album: "A1", year: "2001" })
		const second = fake("second", ["album", "year", "isrc"], { album: "A2", year: "2002", isrc: "ISRC2" })
		const { metadata, sources } = await resolveMetadata(query, [first.provider, second.provider])
		assert.deepEqual(metadata, { album: "A1", year: "2001", isrc: "ISRC2" })
		assert.deepEqual(sources, { album: "first", year: "first", isrc: "second" })
	})
	test("a provider is not called when everything it provides is already filled", async () => {
		const first = fake("first", ["album", "year"], { album: "A1", year: "2001" })
		const second = fake("second", ["album", "year"], { album: "A2" })
		await resolveMetadata(query, [first.provider, second.provider])
		assert.equal(second.calls.length, 0)
	})
	test("providers are told what earlier ones found (known)", async () => {
		const first = fake("first", ["album"], { album: "A1" })
		const second = fake("second", ["lyrics"], { lyrics: "words" })
		await resolveMetadata(query, [first.provider, second.provider])
		assert.deepEqual(second.calls[0].known, { album: "A1" })
	})
	test("unavailable providers are skipped without a call", async () => {
		const off = fake("off", ["album"], { album: "X" }, { available: false })
		const on = fake("on", ["album"], { album: "Y" })
		const { metadata } = await resolveMetadata(query, [off.provider, on.provider])
		assert.equal(off.calls.length, 0)
		assert.equal(metadata.album, "Y")
	})
	test("an error or a throw moves on to the next provider", async () => {
		const broken = fake("broken", ["album"], {}, { result: { status: "error", reason: "HTTP 503" } })
		const throwing = fake("throwing", ["album"], {}, { onCall: () => { throw new Error("boom") } })
		const good = fake("good", ["album"], { album: "Y" })
		const { metadata } = await resolveMetadata(query, [broken.provider, throwing.provider, good.provider])
		assert.equal(metadata.album, "Y")
	})
	test("no-match moves on; a match below the confidence threshold is ignored", async () => {
		const none = fake("none", ["album"], {}, { result: { status: "no-match" } })
		const weak = fake("weak", ["album"], { album: "weak" }, { confidence: 0.5 })
		const strong = fake("strong", ["album"], { album: "strong" }, { confidence: 0.9 })
		const { metadata, sources, answers } = await resolveMetadata(query, [none.provider, weak.provider, strong.provider], { minConfidence: 0.85 })
		assert.equal(metadata.album, "strong")
		assert.equal(sources.album, "strong")
		// every answer is kept, with whether it was used
		assert.deepEqual(answers.map((a) => [a.provider, a.result.status, a.accepted]), [
			["none", "no-match", false], ["weak", "match", false], ["strong", "match", true],
		])
	})
	test("a provider's duration is never used", async () => {
		const p = fake("p", ["album", "durationSec"], { album: "A", durationSec: 999 })
		const { metadata } = await resolveMetadata(query, [p.provider])
		assert.equal("durationSec" in metadata, false)
	})
	test("ids are merged, the first provider's id wins on a clash", async () => {
		const first = fake("first", ["album", "ids"], { album: "A", ids: { musicbrainzRecording: "mb1" } })
		const second = fake("second", ["isrc", "ids"], { isrc: "I", ids: { deezer: "dz1", musicbrainzRecording: "other" } })
		const { metadata } = await resolveMetadata(query, [first.provider, second.provider])
		assert.deepEqual(metadata.ids, { musicbrainzRecording: "mb1", deezer: "dz1" })
	})
	test("every matched provider's cover is kept, in order, so a failed download can try the next", async () => {
		const first = fake("first", ["album", "coverUrl"], { album: "A", coverUrl: "https://a/1.jpg" })
		const second = fake("second", ["coverUrl", "isrc"], { coverUrl: "https://b/2.jpg", isrc: "I" })
		const { metadata, coverUrls } = await resolveMetadata(query, [first.provider, second.provider])
		assert.equal(metadata.coverUrl, "https://a/1.jpg")
		assert.deepEqual(coverUrls, ["https://a/1.jpg", "https://b/2.jpg"])
	})
	test("a slow provider is cut off after the per-provider timeout and the chain goes on", async () => {
		const slow = fake("slow", ["album"], {}, { onCall: (_q, signal) => untilAborted(signal) })
		const good = fake("good", ["album"], { album: "Y" })
		const { metadata } = await resolveMetadata(query, [slow.provider, good.provider], { timeoutMs: 20 })
		assert.equal(metadata.album, "Y")
	})
	test("when the total budget is used up the remaining providers are skipped", async () => {
		const slow = fake("slow", ["album"], {}, { onCall: (_q, signal) => untilAborted(signal) })
		const later = fake("later", ["isrc"], { isrc: "I" })
		const { metadata } = await resolveMetadata(query, [slow.provider, later.provider], { budgetMs: 20, timeoutMs: 5000 })
		assert.equal(later.calls.length, 0)
		assert.deepEqual(metadata, {})
	})
	test("with no providers the result is empty", async () => {
		assert.deepEqual(await resolveMetadata(query, []), { metadata: {}, sources: {}, coverUrls: [], answers: [] })
	})
})

describe("getProviders (the registry)", () => {
	const names = () => getProviders().map((p) => p.name)
	const withEnv = (value: string | undefined, run: () => void) => {
		const previous = process.env.METADATA_PROVIDERS
		if (value === undefined) delete process.env.METADATA_PROVIDERS
		else process.env.METADATA_PROVIDERS = value
		try { run() } finally {
			if (previous === undefined) delete process.env.METADATA_PROVIDERS
			else process.env.METADATA_PROVIDERS = previous
		}
	}
	test("the default chain", () => {
		withEnv(undefined, () => assert.deepEqual(names(), ["musicbrainz", "itunes", "deezer", "lrclib", "ytdlpInfo"]))
	})
	test("METADATA_PROVIDERS sets the providers and their order; unknown names are skipped", () => {
		withEnv("ytdlpInfo, deezer,nope,deezer", () => assert.deepEqual(names(), ["ytdlpInfo", "deezer"]))
	})
})
