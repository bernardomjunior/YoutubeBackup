import { execSync } from "child_process";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os"
import https from "https"
import { Transform } from "stream"

const src = path.dirname(fileURLToPath(import.meta.url));
fs.utimesSync

const yt_dlp = src + "\\yt-dlp.exe";
const ffmpeg_location = src + "\\ffmpeg-full\\bin";
const musics_localtion = src.replace("\\src", "\\musics");
const metadata_localtion = src.replace("\\src", "\\metadata");

export async function downloadAndSaveMetadata(v, thumbnail, title, author, album, year) {
	const folder = `${metadata_localtion}\\${v}`
	const informations = {
		thumbnail: thumbnail,
		title: title,
		author: author,
		album: album,
		year: year
	}
	if (!fs.existsSync(folder)) {
		fs.mkdirSync(folder)
		fs.writeFileSync(`${folder}\\data.json`, JSON.stringify(informations), { spaces: 4 })
		downloadImage(thumbnail, `${folder}\\thumbnail.jpg`)
	}
	download(v, metadata_localtion)
}

function downloadImage(url, file) {
	https.request(url, function (response) {
		var data = new Transform()

		response.on('data', function (chunk) {
			data.push(chunk);
		});

		response.on('end', function () {
			fs.writeFileSync(file, data.read());
		});
	}).end();
}

export async function download(v, downloadFolder) {
	if (v == null || v == undefined) return
	var downloadLocation = musics_localtion
	if ((typeof downloadFolder === 'string' || downloadFolder instanceof String ) && downloadFolder != "") {
		downloadLocation = downloadFolder
	}
	var command = yt_dlp;
	command += ` -f "ba/b"`;
	command += ` -x`;
	command += ` --audio-format mp3`;
	command += ` --write-info-json`;
	command += ` -P "${downloadLocation}\\${v}"`;
	command += ` --ffmpeg-location "${ffmpeg_location}"`;
	command += ` https://www.youtube.com/watch?v=${v}`;
	command = command.replace("\\\\", "\\");

	let isSuccess = false;

	let result = ""

	try {
		result = execSync(command).toString();
	} catch (error) {
		console.log(`error on ${v}: ${error.toString().substring(0, 30)}`);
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

async function moveMusics() {
	var homedir = os.homedir()
	var musicsDirPath = ""

	if (fs.existsSync(`${homedir}\\OneDrive`)) {
		homedir = `${homedir}\\OneDrive`
	}

	if (fs.existsSync(`${homedir}\\Music`)) {
		musicsDirPath = `${homedir}\\Music`
	} else if (fs.existsSync(`${homedir}\\Músicas`)) {
		musicsDirPath = `${homedir}\\Músicas`
	}
	fs.readdirSync(musics_localtion, (err, files) => {
		files.forEach(file => {
			moveSingleMusic(file, musics_localtion, musicsDirPath)
		});
	});
	fs.readdir(metadata_localtion, (err, metadataFiles) => {
		metadataFiles.forEach(metadataFile => {
			const musicPath = `${metadata_localtion}\\${metadataFile}`
			if (fs.statSync(musicPath).isDirectory()) {
				fs.readdir(musicPath, (err, files) => {
					files.forEach(file => {
						moveSingleMusic(file, musicPath, musicsDirPath)
					})
				})
			}
		});
	})
}

function moveSingleMusic(file, startLocation, endLocation) {
	if (file.includes(".mp3")) {
		const oldMusicPath = `${startLocation}\\${file}`
		const newMusicPath = `${endLocation}\\${file}`
		fs.renameSync(oldMusicPath, newMusicPath, function (err) {
			if (err) console.log(err)
			else console.log(`Successfully moved ${file} to musicsFolder`)
		})
	}
}

async function saveBackup(v) {
	let musicList = readBackFile();

	if (musicList.includes(v) || v == null) {
		return;
	}

	fs.appendFile(src + "\\musicBackup.txt", v + "\n", (err) => {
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
		if (v == "" || v == "null") continue;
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
		src + "\\musicBackup.txt",
		difference.join("\n"),
	);
}

function readBackFile() {
	let musicsText = fs.readFileSync(src + "\\musicBackup.txt").toString();
	return musicsText.split("\n");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	moveMusics()
	downloadBackupList();
}
