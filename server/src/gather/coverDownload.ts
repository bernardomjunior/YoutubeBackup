import fsp from "fs/promises";
import { isAllowedThumbnail } from "../core/validation.js"
import { serviceThrottle } from "./providers/http.js"

const MAX_BYTES = 10 * 1024 * 1024
const MAX_REDIRECTS = 5

/**
 * Fetches `url`, following redirects by hand so that every hop is checked against the allowed
 * hosts before it is requested. Resolves undefined when a hop is not allowed or there are too many.
 */
async function fetchAllowed(url: string, signal: AbortSignal): Promise<Response | undefined> {
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		if (!isAllowedThumbnail(url)) return undefined
		const response = await fetch(url, { signal, redirect: "manual" })
		const location = response.headers.get("location")
		if (response.status < 300 || response.status >= 400 || !location) return response
		await response.body?.cancel()
		url = new URL(location, url).href
	}
	return undefined
}

/** At least `COVER_INTERVAL_MS` between two cover downloads, whatever the host. */
const throttle = serviceThrottle("cover", 1000)

/**
 * Downloads a cover over https and writes it to `file`. Only allowed hosts are fetched, including
 * on every redirect, which is checked before it is followed (the Cover Art Archive redirects to
 * archive.org). Gives up after 15 s, ignores non-2xx and non-image responses, and never throws.
 * Resolves true only when the file was written.
 */
export async function downloadCover(url: string, file: string): Promise<boolean> {
	if (!isAllowedThumbnail(url)) return false
	try {
		await throttle.wait()
		const response = await fetchAllowed(url, AbortSignal.timeout(15000))
		if (!response?.ok) return false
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
