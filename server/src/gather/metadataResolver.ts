import { getProviders } from "./providers/index.js"
import type { MetadataProvider, ProviderResult, TrackMetadata, TrackQuery } from "./providers/types.js"
import { defaultMinConfidence } from "./similarity.js"

/** The fields that are asked for; a provider is skipped when it cannot fill any that is still empty. */
const WANTED: ReadonlyArray<keyof TrackMetadata> = [
	"album", "albumArtist", "year", "trackNumber", "trackTotal", "discNumber", "genres", "isrc",
	"lyrics", "syncedLyrics", "coverUrl",
]

/** What one provider answered, kept as the audit trail of its own file (`metadata/<name>.json`). */
export interface ProviderAnswer {
	provider: string
	/** False for a match below the confidence threshold, a no-match and an error. */
	accepted: boolean
	result: ProviderResult
}

export interface Resolution {
	metadata: Partial<TrackMetadata>
	/** Which provider supplied each field (an audit trail for tags.json). */
	sources: Record<string, string>
	/** The cover of every provider that matched, in chain order, so a failed download can try the next. */
	coverUrls: string[]
	/** The answer of every provider that was asked, in chain order. */
	answers: ProviderAnswer[]
}

export interface ResolveOptions {
	minConfidence?: number
	/** Per provider request; default `METADATA_TIMEOUT_MS` or 10 s. */
	timeoutMs?: number
	/** Total for one song, so the gather stage is never blocked for long; default 30 s. */
	budgetMs?: number
}

const isFilled = (value: unknown): boolean =>
	Array.isArray(value) ? value.length > 0 : typeof value === "string" ? value !== "" : value !== undefined && value !== null

/**
 * Walks the providers in order. A provider is called only if it can fill a field that is still
 * missing; the first match fills what it has and later ones only fill the gaps. Unavailable
 * providers are skipped without an error, failures are logged and skipped, and matches below the
 * confidence threshold are ignored. It never imports a specific provider and never throws.
 */
export async function resolveMetadata(
	query: TrackQuery,
	providers: MetadataProvider[] = getProviders(),
	options: ResolveOptions = {},
): Promise<Resolution> {
	const minConfidence = options.minConfidence ?? defaultMinConfidence()
	const timeoutMs = options.timeoutMs ?? (Number(process.env.METADATA_TIMEOUT_MS) || 10_000)
	const budget = AbortSignal.timeout(options.budgetMs ?? 30_000)

	const metadata: Partial<TrackMetadata> = {}
	const sources: Record<string, string> = {}
	const coverUrls: string[] = []
	const answers: ProviderAnswer[] = []

	for (const provider of providers) {
		if (budget.aborted) {
			console.log(`metadata: time budget used up, skipping ${provider.name} and the rest`)
			break
		}
		if (!provider.isAvailable()) continue
		const missing = WANTED.filter((key) => !isFilled(metadata[key]))
		if (!provider.provides.some((key) => missing.includes(key))) continue

		let result: ProviderResult
		try {
			result = await provider.lookup({ ...query, known: { ...metadata } }, AbortSignal.any([budget, AbortSignal.timeout(timeoutMs)]))
		} catch (error) {
			result = { status: "error", reason: String(error).substring(0, 200) }
		}
		const accepted = result.status === "match" && result.confidence >= minConfidence
		answers.push({ provider: provider.name, accepted, result })
		if (result.status === "error") {
			console.log(`metadata provider ${provider.name} failed: ${result.reason}`)
			continue
		}
		if (result.status !== "match" || !accepted) continue

		for (const [key, value] of Object.entries(result.metadata) as [keyof TrackMetadata, unknown][]) {
			if (key === "durationSec" || !isFilled(value)) continue // a provider's duration is never used
			if (key === "coverUrl" && typeof value === "string" && !coverUrls.includes(value)) coverUrls.push(value)
			if (key === "ids") {
				metadata.ids = { ...(value as Record<string, string>), ...metadata.ids }
			} else if (!isFilled(metadata[key])) {
				;(metadata as Record<string, unknown>)[key] = value
				sources[key] = provider.name
			}
		}
	}
	return { metadata, sources, coverUrls, answers }
}
