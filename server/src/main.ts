import express, { type Request, type Response } from "express"
import { downloadAndSaveMetadata, downloadBackupList } from "./downloader.js"
import { isValidVideoId } from "./validation.js"

const app = express();
const port = Number(process.env.PORT) || 8080;

// Last video id received, used to avoid re-processing the same song on repeated requests
let lastv = ""

// Only the YouTube Music site and the Firefox extension may call this server
const ALLOWED_ORIGIN = /^(https:\/\/music\.youtube\.com|moz-extension:\/\/.+)$/

app.disable("x-powered-by")

/**
 * GET / handler: receives the currently playing song from the extension.
 * Rejects requests that are not CORS requests from an allowed origin (403), ignores requests
 * without a valid video id, and otherwise starts saving metadata and downloading the song
 * (once per consecutive id). Replies "ok" or "ignored".
 */
app.get("/", (req: Request, res: Response) => {
	// Block cross-site requests from arbitrary web pages (img tags, forms, other origins)
	const origin = req.get("origin")
	if (req.get("sec-fetch-mode") !== "cors" || !origin || !ALLOWED_ORIGIN.test(origin)) {
		console.log(`rejected request: origin=${origin} mode=${req.get("sec-fetch-mode")}`)
		return res.status(403).send("forbidden")
	}
	res.set("Access-Control-Allow-Origin", origin)
	res.set("Vary", "Origin")
	const v = req.query.v
	const thumbnail = req.query.thumbnail
	const title = req.query.title
	const author = req.query.author
	const album = req.query.album
	const year = req.query.year
	if (!isValidVideoId(v)) {
		// the extension also sends v=null on non-video pages; ignore quietly
		return res.send("ignored")
	}
	if (lastv != v) {
		console.log(v)
		downloadAndSaveMetadata(v, thumbnail, title, author, album, year)
	}
	lastv = v
	res.send("ok")
});

// Listen on localhost only, so the server is not reachable from the network
app.listen(port, "127.0.0.1");

console.log("youtube downloader started at port " + port);

// On startup, retry any songs that failed to download previously
downloadBackupList()
