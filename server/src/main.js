import express from "express"
import { downloadAndSaveMetadata, downloadBackupList } from "./downloader.js"

const app = express();
const port = 80;

let lastv = ""

app.get("/", (req, res) => {
	let v = req.query.v
	const thumbnail = req.query.thumbnail
	const title = req.query.title
	const author = req.query.author
	const album = req.query.album
	const year = req.query.year
	if (lastv != v && v != null && v != "null") {
		console.log(v)
		downloadAndSaveMetadata(v, thumbnail, title, author, album, year)
	}
	lastv = v
	res.send("ok")
});

app.listen(port);

console.log("youtube downloader started at port " + port);

downloadBackupList()
