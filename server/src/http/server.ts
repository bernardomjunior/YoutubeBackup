import express, { type Express, type Request, type Response } from "express"
import path from "path";
import fsp from "fs/promises";
import type { SongRequest } from "../pipeline/jobFiles.js"
import { isValidVideoId } from "../validation.js"

// Only the YouTube Music site and the Firefox extension may call this server
const ALLOWED_ORIGIN = /^(https:\/\/music\.youtube\.com|moz-extension:\/\/.+)$/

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
 * requests that are not CORS requests from an allowed origin (403), ignores requests without a
 * valid video id, and otherwise records the song (once per consecutive id). Replies "ok" or
 * "ignored".
 */
export function createApp(requestsDir: string): Express {
	const app = express();
	// Last video id received: the extension repeats the same song many times while it plays
	let lastVideoId = ""

	app.disable("x-powered-by")

	app.get("/", (req: Request, res: Response) => {
		// Block cross-site requests from arbitrary web pages (img tags, forms, other origins)
		const origin = req.get("origin")
		if (req.get("sec-fetch-mode") !== "cors" || !origin || !ALLOWED_ORIGIN.test(origin)) {
			console.log(`rejected request: origin=${origin} mode=${req.get("sec-fetch-mode")}`)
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
				.then((isNew) => { if (isNew) console.log(`requested ${videoId}`) })
				.catch((error) => console.log(`error recording ${videoId}: ${String(error).substring(0, 200)}`))
		}
		res.send("ok")
	});

	return app
}
