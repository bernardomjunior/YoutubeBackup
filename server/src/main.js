import express from "express"
import { downloadAndSaveMetadata, downloadBackupList, isValidVideoId } from "./downloader.js"

const app = express();
const port = process.env.PORT || 8080;

let lastv = ""

const ALLOWED_ORIGIN = /^(https:\/\/music\.youtube\.com|moz-extension:\/\/.+)$/

app.disable("x-powered-by")

app.get("/", (req, res) => {
	// Block cross-site requests from arbitrary web pages (img tags, forms, other origins)
	const origin = req.get("origin")
	if (req.get("sec-fetch-mode") !== "cors" || !origin || !ALLOWED_ORIGIN.test(origin)) {
		console.log(`rejected request: origin=${origin} mode=${req.get("sec-fetch-mode")}`)
		return res.status(403).send("forbidden")
	}
	res.set("Access-Control-Allow-Origin", origin)
	res.set("Vary", "Origin")
	let v = req.query.v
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

app.listen(port, "127.0.0.1");

console.log("youtube downloader started at port " + port);

downloadBackupList()
