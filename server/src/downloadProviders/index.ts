import ytdlp from "./ytdlp.js"
import type { DownloadProvider } from "./types.js"

/** The only place that knows which download tools exist. A new tool is one file plus one entry here. */
const all: DownloadProvider[] = [ytdlp]

const DEFAULT_ORDER = "ytdlp"

/**
 * The enabled download providers in the order they are tried: `DOWNLOAD_PROVIDERS` (comma
 * separated names), default `ytdlp`. Unknown names are logged and skipped.
 */
export function getDownloadProviders(): DownloadProvider[] {
	const names = (process.env.DOWNLOAD_PROVIDERS?.trim() || DEFAULT_ORDER).split(",").map((n) => n.trim()).filter(Boolean)
	const providers: DownloadProvider[] = []
	for (const name of names) {
		const provider = all.find((p) => p.name.toLowerCase() === name.toLowerCase())
		if (!provider) console.log(`unknown download provider "${name}" in DOWNLOAD_PROVIDERS`)
		else if (!providers.includes(provider)) providers.push(provider)
	}
	return providers
}
