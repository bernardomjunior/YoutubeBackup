/**
 * Judges whether a provider's candidate is the song we are looking for. Shared by the providers
 * (it is a utility, not a provider). A wrong match is worse than none, so it is strict.
 */

export interface QueryLike {
	title: string
	artist?: string
	album?: string
	durationSec?: number
	kind: "release" | "video"
}

export interface Candidate {
	title: string
	artists: string[]
	album?: string
	durationSec?: number
	/** Extra text scanned for version words (a disambiguation, the album title). */
	versionText?: string
}

export type Verdict = { accepted: true; confidence: number } | { accepted: false; reason: string }

/** `METADATA_MIN_CONFIDENCE`, default 0.85. */
export function defaultMinConfidence(): number {
	const n = Number(process.env.METADATA_MIN_CONFIDENCE)
	return n > 0 && n <= 1 ? n : 0.85
}

/**
 * Normalizes text for comparison: no accents, lowercase, `&` as "and", `feat./ft.` parts (also a
 * bracketed group) removed, punctuation removed, spaces collapsed.
 */
export function normalize(text: string): string {
	return text
		.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()
		.replace(/[([]\s*(?:feat\.?|ft\.?|featuring)\s[^)\]]*[)\]]/g, " ")
		.replace(/\s(?:feat\.?|ft\.?|featuring)\s.*$/, " ")
		.replace(/&/g, " and ")
		.replace(/[^\p{L}\p{N}\s]/gu, " ")
		.replace(/\s+/g, " ").trim()
}

/** Jaro-Winkler similarity, 0 to 1. */
export function jaroWinkler(a: string, b: string): number {
	if (a === b) return a.length ? 1 : 0
	if (!a.length || !b.length) return 0
	const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1)
	const aMatched = new Array<boolean>(a.length).fill(false)
	const bMatched = new Array<boolean>(b.length).fill(false)
	let matches = 0
	for (let i = 0; i < a.length; i++) {
		for (let j = Math.max(0, i - window); j <= Math.min(b.length - 1, i + window); j++) {
			if (!bMatched[j] && a[i] === b[j]) {
				aMatched[i] = bMatched[j] = true
				matches++
				break
			}
		}
	}
	if (!matches) return 0
	let transpositions = 0
	let k = 0
	for (let i = 0; i < a.length; i++) {
		if (!aMatched[i]) continue
		while (!bMatched[k]) k++
		if (a[i] !== b[k]) transpositions++
		k++
	}
	const jaro = (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3
	let prefix = 0
	while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix++
	return jaro + prefix * 0.1 * (1 - jaro)
}

/** Shared words divided by the words of the shorter string (of the longer one if the shorter has 1 word). */
function tokenScore(a: string, b: string): number {
	const wordsA = new Set(a.split(" ").filter(Boolean))
	const wordsB = new Set(b.split(" ").filter(Boolean))
	if (!wordsA.size || !wordsB.size) return 0
	let shared = 0
	for (const word of wordsA) if (wordsB.has(word)) shared++
	const shorter = Math.min(wordsA.size, wordsB.size)
	// A single shared word must not make "Stay" equal to "Stay With Me"
	return shared / (shorter > 1 ? shorter : Math.max(wordsA.size, wordsB.size))
}

/** String score, 0 to 1: the higher of Jaro-Winkler (typos, `P!nk`/`Pink`) and the token score (word order). */
export function stringScore(a: string, b: string): number {
	const na = normalize(a)
	const nb = normalize(b)
	if (!na || !nb) return 0
	return Math.max(jaroWinkler(na, nb), tokenScore(na, nb))
}

const VERSION_WORDS = /\b(live|remix|acoustic|instrumental|karaoke|cover|demo|radio edit|re ?record(?:ed)?)\b/g

/** Words that mark another version of a song (`live`, `remix`, `acoustic`...). */
export function versionWords(text: string): Set<string> {
	const found = new Set<string>()
	for (const match of normalize(text).matchAll(VERSION_WORDS)) {
		found.add(match[1].startsWith("re") && match[1] !== "remix" ? "rerecord" : match[1])
	}
	return found
}

/**
 * Judges one candidate against the query. Rejects another version (one side has a version word the
 * other lacks) and, for a Topic release, a duration more than 5 s off. Otherwise confidence is
 * `0.6 * title + 0.4 * artist` plus a small album bonus (a duration more than 30 s off lowers it for a
 * plain video). Accepted when the title score is at least 0.85, the artist score at least 0.7 and the
 * confidence at least `minConfidence`.
 */
export function judge(query: QueryLike, candidate: Candidate, minConfidence = defaultMinConfidence()): Verdict {
	const wanted = versionWords(query.title)
	const offered = versionWords(`${candidate.title} ${candidate.versionText ?? ""}`)
	for (const word of new Set([...wanted, ...offered])) {
		if (wanted.has(word) !== offered.has(word)) return { accepted: false, reason: `version word "${word}"` }
	}

	const title = stringScore(query.title, candidate.title)
	const artist = query.artist ? Math.max(0, ...candidate.artists.map((name) => stringScore(query.artist!, name))) : 0
	if (title < 0.85) return { accepted: false, reason: "title differs" }
	if (artist < 0.7) return { accepted: false, reason: "artist differs" }

	let confidence = 0.6 * title + 0.4 * artist
	if (query.album && candidate.album) confidence += 0.05 * stringScore(query.album, candidate.album)
	if (query.durationSec && candidate.durationSec) {
		const difference = Math.abs(query.durationSec - candidate.durationSec)
		if (query.kind === "release" && difference > 5) return { accepted: false, reason: "duration differs" }
		if (query.kind === "video" && difference > 30) confidence -= 0.1
	}
	confidence = Math.min(1, confidence)
	return confidence >= minConfidence ? { accepted: true, confidence } : { accepted: false, reason: "low confidence" }
}
