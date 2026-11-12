import deezer from "./deezer.js"
import itunes from "./itunes.js"
import lrclib from "./lrclib.js"
import musicbrainz from "./musicbrainz.js"
import ytdlpInfo from "./ytdlpInfo.js"
import type { MetadataProvider } from "./types.js"

/** The only place that knows which providers exist. Phase 2 providers (with a key) are added here later. */
const all: MetadataProvider[] = [musicbrainz, itunes, deezer, lrclib, ytdlpInfo]

const DEFAULT_ORDER = "musicbrainz,itunes,deezer,lrclib,ytdlpInfo"

/**
 * The enabled providers in chain order: `METADATA_PROVIDERS` (comma separated names), default
 * `musicbrainz,itunes,deezer,lrclib,ytdlpInfo`. Unknown names are logged and skipped.
 */
export function getProviders(): MetadataProvider[] {
	const names = (process.env.METADATA_PROVIDERS?.trim() || DEFAULT_ORDER).split(",").map((n) => n.trim()).filter(Boolean)
	const providers: MetadataProvider[] = []
	for (const name of names) {
		const provider = all.find((p) => p.name.toLowerCase() === name.toLowerCase())
		if (!provider) console.log(`unknown metadata provider "${name}" in METADATA_PROVIDERS`)
		else if (!providers.includes(provider)) providers.push(provider)
	}
	return providers
}
