const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const THUMBNAIL_HOSTS = [
	// Google/YouTube (the extension's thumbnail and yt-dlp's)
	/(^|\.)googleusercontent\.com$/, /(^|\.)ytimg\.com$/, /(^|\.)ggpht\.com$/,
	// Metadata providers' covers: Cover Art Archive (redirects to archive.org), iTunes, Deezer
	/^coverartarchive\.org$/, /(^|\.)archive\.org$/, /(^|\.)mzstatic\.com$/, /(^|\.)dzcdn\.net$/,
]

/**
 * Checks that a value is a well-formed YouTube video id (11 chars of A-Z, a-z, 0-9, _ or -).
 * Used as a guard before the id is used in paths or passed to yt-dlp.
 */
export function isValidVideoId(v: unknown): v is string {
	return typeof v === "string" && VIDEO_ID.test(v)
}

/**
 * Checks that a thumbnail/cover URL is https and hosted on a known image domain (Google/YouTube,
 * Cover Art Archive, iTunes, Deezer), so the server never fetches arbitrary URLs. Returns false for invalid URLs.
 */
export function isAllowedThumbnail(url: unknown): url is string {
	if (typeof url !== "string") return false
	try {
		const u = new URL(url)
		return u.protocol === "https:" && THUMBNAIL_HOSTS.some(r => r.test(u.hostname))
	} catch {
		return false
	}
}
