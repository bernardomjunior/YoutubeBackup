import fsp from "fs/promises";
import { isAllowedThumbnail } from "./validation.js"
import { serviceThrottle } from "./metadataProviders/http.js"

const MAX_BYTES = 10 * 1024 * 1024

/** At least `COVER_INTERVAL_MS` between two cover downloads, whatever the host. */
const throttle = serviceThrottle("cover", 1000)

/**
 * Downloads a cover over https and writes it to `file`. Only allowed hosts are fetched, and the
 * host is checked again on the final URL after redirects (the Cover Art Archive redirects to
 * archive.org). Gives up after 15 s, ignores non-2xx and non-image responses, and never throws.
 * Resolves true only when the file was written.
 */
export async function downloadCover(url: string, file: string): Promise<boolean> {
	if (!isAllowedThumbnail(url)) return false
	try {
		await throttle.wait()
		const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
		if (!response.ok || !isAllowedThumbnail(response.url)) return false
		if (!(response.headers.get("content-type") ?? "").startsWith("image/")) return false
		const bytes = Buffer.from(await response.arrayBuffer())
		if (!bytes.length || bytes.length > MAX_BYTES) return false
		await fsp.writeFile(file, bytes)
		return true
	} catch (error) {
		console.log(`error downloading cover: ${String(error).substring(0, 200)}`)
		return false
	}
}
