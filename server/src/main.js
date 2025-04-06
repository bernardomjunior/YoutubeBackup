import express from "express"
import { download, downloadBackupList } from "./downloader.js"

const app = express();
const port = 80;

let lastv = ""

app.get("/", (req, res) => {
	let v = req.query.v
	if (lastv != v && v != null && v != "null") {
		console.log(v)
		download(v)
	}
	lastv = v
	res.send("ok")
});

app.listen(port);

console.log("youtube downloader started at port " + port);

downloadBackupList()
