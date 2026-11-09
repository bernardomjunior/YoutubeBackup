import { execFileSync } from "child_process";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os"
import https from "https"
import { Transform } from "stream"

const src = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(src, "..");

// Prefer the yt-dlp binary installed by scripts/install.sh, fall back to PATH
const localYtDlp = path.join(root, "bin", "yt-dlp");
const yt_dlp = fs.existsSync(localYtDlp) ? localYtDlp : "yt-dlp";
const metadata_localtion = path.join(root, "metadata");
const backupFile = path.join(src, "musicBackup.txt");

fs.mkdirSync(metadata_localtion, { recursive: true });

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const THUMBNAIL_HOSTS = [/(^|\.)googleusercontent\.com$/, /(^|\.)ytimg\.com$/, /(^|\.)ggpht\.com$/]

export function isValidVideoId(v) {
	return typeof v === "string" && VIDEO_ID.test(v)
}

function isAllowedThumbnail(url) {
	try {
		const u = new URL(url)
		return u.protocol === "https:" && THUMBNAIL_HOSTS.some(r => r.test(u.hostname))
	} catch {
		return false
	}
}

const str = (x) => (typeof x === "string" ? x.slice(0, 500) : undefined)

export async function downloadAndSaveMetadata(v, thumbnail, title, author, album, year) {
	if (!isValidVideoId(v)) return
	title = str(title); author = str(author); album = str(album); year = str(year)
	thumbnail = typeof thumbnail === "string" ? thumbnail : undefined
	const folder = path.join(metadata_localtion, v)
	const informations = {
		thumbnail: thumbnail,
		title: title,
		author: author,
		album: album,
		year: year
	}
	if (!fs.existsSync(folder)) {
		fs.mkdirSync(folder)
		fs.writeFileSync(path.join(folder, "data.json"), JSON.stringify(informations, null, 4))
		if (isAllowedThumbnail(thumbnail)) downloadImage(thumbnail, path.join(folder, "thumbnail.jpg"))
		download(v)
	}
}

function downloadImage(url, file) {
	const req = https.request(url, function (response) {
		if (response.statusCode !== 200) { response.resume(); return }
		var data = new Transform()

		response.on('data', function (chunk) {
			data.push(chunk);
		});

		response.on('end', function () {
			const buf = data.read();
			if (buf) fs.writeFileSync(file, buf);
		});
		response.on('error', (err) => console.log(err));
	});
	req.setTimeout(15000, () => req.destroy());
	req.on('error', (err) => console.log(err));
	req.end();
}

export async function download(v) {
	if (!isValidVideoId(v)) return false

	const args = [
		"-f", "ba/b",
		"-x",
		"--audio-format", "mp3",
		"--write-info-json",
		"-P", path.join(metadata_localtion, v),
		"--", `https://www.youtube.com/watch?v=${v}`,
	];

	let isSuccess = false;
	let result = ""

	try {
		result = execFileSync(yt_dlp, args, { stdio: ["ignore", "pipe", "pipe"] }).toString();
	} catch (error) {
		console.log(`error on ${v}: ${error.toString().substring(0, 200)}`);
	}
	if (result.includes("Deleting original")) {
		console.log("Downloaded " + v);
		isSuccess = true;
	} else if (result.includes("has already been downloaded")) {
		console.log("Duplicated " + v);
		isSuccess = true;
	} else {
		console.log(result);
	}
	if (!isSuccess) {
		saveBackup(v);
	}
	moveMusics()
	return isSuccess;
}

function getMusicsDir() {
	const home = os.homedir()
	if (process.env.MUSIC_DIR) return process.env.MUSIC_DIR
	try {
		const dir = execFileSync("xdg-user-dir", ["MUSIC"]).toString().trim()
		if (dir && dir !== home) return dir
	} catch { }
	return path.join(home, "Music")
}

async function moveMusics() {
	const musicsDirPath = getMusicsDir()
	fs.mkdirSync(musicsDirPath, { recursive: true })
	for (const metadataFile of fs.readdirSync(metadata_localtion)) {
		const musicPath = path.join(metadata_localtion, metadataFile)
		if (fs.statSync(musicPath).isDirectory()) {
			for (const file of fs.readdirSync(musicPath)) {
				moveSingleMusic(file, musicPath, musicsDirPath)
			}
		}
	}
}

function moveSingleMusic(file, startLocation, endLocation) {
	if (file.endsWith(".mp3")) {
		try {
			// copy+unlink so it also works across filesystems
			const oldMusicPath = path.join(startLocation, file)
			const newMusicPath = path.join(endLocation, file)
			fs.copyFileSync(oldMusicPath, newMusicPath)
			fs.unlinkSync(oldMusicPath)
			console.log(`Successfully moved ${file} to musicsFolder`)
		} catch (err) {
			console.log(err)
		}
	}
}

async function saveBackup(v) {
	let musicList = readBackFile();

	if (musicList.includes(v) || v == null) {
		return;
	}

	fs.appendFile(backupFile, v + "\n", (err) => {
		if (err) {
			return console.log(err);
		}
		console.log("salvou back file de " + v);
	});
}

export async function downloadBackupList() {
	let musicList = readBackFile();
	if (musicList.length == 0) return;
	if (musicList.length == 1 && musicList[0] == "") return
	let downloadMusics = [];

	for (let i = 0; i < musicList.length; i++) {
		const v = musicList[i];
		if (!isValidVideoId(v)) continue;
		const hasDownloaded = await download(v);
		if (hasDownloaded) {
			downloadMusics.push(v);
		}
	}

	const latestBackups = readBackFile();
	let difference = latestBackups.filter((x) => !downloadMusics.includes(x));

	console.log(
		`downloaded ${downloadMusics.length} music(s), but ${difference} failed`,
	);
	fs.writeFileSync(
		backupFile,
		difference.join("\n"),
	);
}

function readBackFile() {
	if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, "");
	let musicsText = fs.readFileSync(backupFile).toString();
	return musicsText.split("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	moveMusics()
	downloadBackupList();
}
