import express, { type Express, type Request, type Response } from "express"
import path from "path";
import fsp from "fs/promises";
import { createHash, timingSafeEqual } from "crypto"
import type { SongRequest } from "../pipeline/jobFiles.js"
import { isValidVideoId } from "../core/validation.js"

const YOUTUBE_MUSIC_ORIGIN = "https://music.youtube.com"
const ANY_EXTENSION_ORIGIN = /^moz-extension:\/\/[0-9a-f-]+$/

/**
 * Whether `origin` may call this server: the YouTube Music site, and the Firefox extension. With
 * `extensionOrigin` set (EXTENSION_ORIGIN, e.g. `moz-extension://<uuid>`), only that extension is
 * accepted; without it any Firefox extension is.
 */
export function isAllowedOrigin(origin: string, extensionOrigin?: string): boolean {
	if (origin === YOUTUBE_MUSIC_ORIGIN) return true
	return extensionOrigin ? origin === extensionOrigin : ANY_EXTENSION_ORIGIN.test(origin)
}

/**
 * Whether `sent` (the X-Extension-Token header) matches `expected` (EXTENSION_TOKEN). Without an
 * expected token every request passes. Compared in constant time; hashing first makes both sides
 * the same length.
 */
export function isValidToken(sent: string | undefined, expected?: string): boolean {
	if (!expected) return true
	if (!sent) return false
	const digest = (s: string) => createHash("sha256").update(s).digest()
	return timingSafeEqual(digest(sent), digest(expected))
}

export interface AppOptions {
	/** EXTENSION_ORIGIN: the only extension origin accepted. */
	extensionOrigin?: string
	/** EXTENSION_TOKEN: the secret every request must carry in X-Extension-Token. */
	token?: string
}

/** `<id> "<title>" by <author>` for the log, leaving out what the extension did not send. */
export function describeSong({ videoId, title, author }: SongRequest): string {
	return videoId + (title ? ` "${title}"` : "") + (author ? ` by ${author}` : "")
}

/** The value cut to `max` characters if it is a non-empty string, otherwise undefined. */
const text = (x: unknown, max = 500): string | undefined => (typeof x === "string" && x ? x.slice(0, max) : undefined)

/**
 * Records a song to download as `<requestsDir>/<videoId>.json`. That file is all this server
 * produces: it starts nothing itself, the download stage finds the file on its next tick.
 *
 * The file appears complete or not at all (it is written under a hidden name, then linked), and
 * an existing request is never replaced. Returns false when one was already there.
 */
export async function writeRequest(requestsDir: string, request: SongRequest): Promise<boolean> {
	const file = path.join(requestsDir, `${request.videoId}.json`)
	const temp = path.join(requestsDir, `.${request.videoId}.${process.pid}.tmp`)
	await fsp.writeFile(temp, JSON.stringify(request, null, 4))
	try {
		// `link` fails if the request exists, unlike `rename`
		await fsp.link(temp, file)
		return true
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "EEXIST") return false
		throw error
	} finally {
		await fsp.rm(temp, { force: true })
	}
}

/**
 * The HTTP app. `GET /` receives the currently playing song from the extension: it rejects
 * requests that are not CORS requests from an allowed origin, or that lack the token when one is
 * set (403), ignores requests without a
 * valid video id, and otherwise records the song (once per consecutive id). Replies "ok" or
 * "ignored".
 */
export function createApp(requestsDir: string, { extensionOrigin, token }: AppOptions = {}): Express {
	const app = express();
	// Last video id received: the extension repeats the same song many times while it plays
	let lastVideoId = ""

	app.disable("x-powered-by")

	// CORS preflight: the X-Extension-Token header makes the browser ask first whether it may send
	// it. Without this answer it never sends the real request. A preflight carries no token, so
	// only the origin is checked here; the token is checked on the GET itself.
	app.options("/", (req: Request, res: Response) => {
		const origin = req.get("origin")
		if (!origin || !isAllowedOrigin(origin, extensionOrigin)) {
			console.log(`rejected preflight: origin=${origin}`)
			return res.status(403).send("forbidden")
		}
		res.set("Access-Control-Allow-Origin", origin)
		res.set("Access-Control-Allow-Methods", "GET")
		res.set("Access-Control-Allow-Headers", "X-Extension-Token")
		// The answer is the same every time; let the browser reuse it for 10 minutes
		res.set("Access-Control-Max-Age", "600")
		res.set("Vary", "Origin")
		res.status(204).end()
	})

	app.get("/", (req: Request, res: Response) => {
		// Block cross-site requests from arbitrary web pages (img tags, forms, other origins)
		const origin = req.get("origin")
		if (req.get("sec-fetch-mode") !== "cors" || !origin || !isAllowedOrigin(origin, extensionOrigin)) {
			console.log(`rejected request: origin=${origin} mode=${req.get("sec-fetch-mode")}`)
			return res.status(403).send("forbidden")
		}
		// Block other extensions: they pass the origin check, but they do not know the token
		if (!isValidToken(req.get("x-extension-token"), token)) {
			console.log(`rejected request: missing or wrong token (origin=${origin})`)
			return res.status(403).send("forbidden")
		}
		res.set("Access-Control-Allow-Origin", origin)
		res.set("Vary", "Origin")
		const videoId = req.query.v
		if (!isValidVideoId(videoId)) {
			// the extension also sends v=null on non-video pages; ignore quietly
			return res.send("ignored")
		}
		if (lastVideoId !== videoId) {
			lastVideoId = videoId
			const request: SongRequest = {
				videoId,
				title: text(req.query.title),
				author: text(req.query.author),
				album: text(req.query.album),
				year: text(req.query.year),
				thumbnail: text(req.query.thumbnail, 2000),
			}
			// Not awaited, so the extension is not held up
			writeRequest(requestsDir, request)
				.then((isNew) => console.log(`${describeSong(request)}: ${isNew ? "requested" : "already requested"}`))
				.catch((error) => console.log(`error recording ${videoId}: ${String(error).substring(0, 200)}`))
		}
		res.send("ok")
	});

	return app
}
