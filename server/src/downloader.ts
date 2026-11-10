import { execFileSync } from "child_process";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import os from "os"
import https from "https"
import { Transform } from "stream"

// Folder of this file (src/ when run with ts tooling, dist/ when compiled)
const here = path.dirname(fileURLToPath(import.meta.url));
// Server root, one level above src/ or dist/
const root = path.resolve(here, "..");

// Prefer the yt-dlp binary installed by scripts/install.sh, fall back to PATH
const localYtDlp = path.join(root, "bin", "yt-dlp");
const yt_dlp = fs.existsSync(localYtDlp) ? localYtDlp : "yt-dlp";
const metadata_localtion = path.join(root, "metadata");
// Always kept in src/ so the list survives rebuilds of dist/
const backupFile = path.join(root, "src", "musicBackup.txt");

fs.mkdirSync(metadata_localtion, { recursive: true });

const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/
const THUMBNAIL_HOSTS = [/(^|\.)googleusercontent\.com$/, /(^|\.)ytimg\.com$/, /(^|\.)ggpht\.com$/]

/**
 * Checks that a value is a well-formed YouTube video id (11 chars of A-Z, a-z, 0-9, _ or -).
 * Used as a guard before the id is used in paths or passed to yt-dlp.
 */
export function isValidVideoId(v: unknown): v is string {
	return typeof v === "string" && VIDEO_ID.test(v)
}

/**
 * Checks that a thumbnail URL is https and hosted on a known Google/YouTube image domain,
 * so the server never fetches arbitrary URLs. Returns false for invalid URLs.
 */
function isAllowedThumbnail(url: unknown): url is string {
	if (typeof url !== "string") return false
	try {
		const u = new URL(url)
		return u.protocol === "https:" && THUMBNAIL_HOSTS.some(r => r.test(u.hostname))
	} catch {
		return false
	}
}

/**
 * Returns the value truncated to 500 characters if it is a string, otherwise undefined.
 * Used to sanitize free-text fields received from the extension.
 */
const str = (x: unknown): string | undefined => (typeof x === "string" ? x.slice(0, 500) : undefined)

/**
 * Saves a song's metadata (data.json and thumbnail) in metadata/<videoId>/ and starts the
 * audio download. Does nothing if the id is invalid or the folder already exists
 * (the song was already handled).
 */
export async function downloadAndSaveMetadata(
	v: unknown,
	thumbnail: unknown,
	title: unknown,
	author: unknown,
	album: unknown,
	year: unknown,
): Promise<void> {
	if (!isValidVideoId(v)) return
	const informations = {
		thumbnail: typeof thumbnail === "string" ? thumbnail : undefined,
		title: str(title),
		author: str(author),
		album: str(album),
		year: str(year),
	}
	const folder = path.join(metadata_localtion, v)
	if (!fs.existsSync(folder)) {
		fs.mkdirSync(folder)
		fs.writeFileSync(path.join(folder, "data.json"), JSON.stringify(informations, null, 4))
		// Wait for the cover so it can be embedded into the mp3 after the audio download
		if (isAllowedThumbnail(informations.thumbnail)) await downloadImage(informations.thumbnail, path.join(folder, "thumbnail.jpg"))
		download(v)
	}
}

/**
 * Downloads an image over https and writes it to `file`. Gives up after 15s of inactivity,
 * ignores non-200 responses, and only logs errors (never throws). The returned promise
 * always resolves, once the file is written or the attempt has failed.
 */
function downloadImage(url: string, file: string): Promise<void> {
	return new Promise((resolve) => {
		const req = https.request(url, function (response) {
			if (response.statusCode !== 200) { response.resume(); resolve(); return }
			const data = new Transform()

			response.on('data', function (chunk) {
				data.push(chunk);
			});

			response.on('end', function () {
				const buf = data.read();
				if (buf) fs.writeFileSync(file, buf);
				resolve()
			});
			response.on('error', (err) => { console.log(err); resolve() });
		});
		req.setTimeout(15000, () => req.destroy());
		req.on('error', (err) => { console.log(err); resolve() });
		req.end();
	})
}

/** Reads and parses a JSON file, returning an empty object if it is missing or invalid. */
function readJson(file: string): Record<string, unknown> {
	try {
		return JSON.parse(fs.readFileSync(file).toString())
	} catch {
		return {}
	}
}

/** Returns the value if it is a non-empty string, otherwise undefined. */
const nonEmpty = (x: unknown): string | undefined => (typeof x === "string" && x.trim() ? x.trim() : undefined)

/**
 * Writes ID3 tags (title, artist, album, year, source url) and the square cover into every
 * mp3 in metadata/<videoId>/ with ffmpeg. Values come from the extension's data.json, falling
 * back to yt-dlp's info json (track/artist/album, then channel and upload year). The audio is
 * copied untouched. Failures are logged and leave the untagged mp3 in place.
 */
function tagMp3(v: string): void {
	const folder = path.join(metadata_localtion, v)
	const files = fs.readdirSync(folder)
	const infoFile = files.find((f) => f.endsWith(".info.json"))
	const data = readJson(path.join(folder, "data.json"))
	const info = infoFile ? readJson(path.join(folder, infoFile)) : {}

	const title = nonEmpty(data.title) ?? nonEmpty(info.track) ?? nonEmpty(info.title)
	const artist = nonEmpty(data.author) ?? nonEmpty(info.artist) ?? nonEmpty(info.channel)
	const album = nonEmpty(data.album) ?? nonEmpty(info.album)
	const yearCandidates = [data.year, info.release_year, nonEmpty(info.upload_date)?.slice(0, 4)]
	const year = yearCandidates.map((y) => String(y ?? "")).find((y) => /^\d{4}$/.test(y))

	const cover = path.join(folder, "thumbnail.jpg")
	const hasCover = fs.existsSync(cover)

	for (const file of files.filter((f) => f.endsWith(".mp3"))) {
		const input = path.join(folder, file)
		const output = path.join(folder, `tagging-${file}`)
		const args = ["-loglevel", "error", "-y", "-i", input]
		if (hasCover) args.push("-i", cover)
		args.push("-map", "0:a")
		if (hasCover) {
			// Re-encode the cover (needed for the square crop); the audio is copied as is
			args.push("-map", "1:v", "-c:v", "mjpeg", "-vf", "crop='min(iw,ih)':'min(iw,ih)'",
				"-metadata:s:v", "title=Album cover", "-metadata:s:v", "comment=Cover (front)")
		}
		args.push("-c:a", "copy", "-id3v2_version", "3")
		const tags: Record<string, string | undefined> = {
			title, artist, album, album_artist: artist, date: year,
			comment: `https://music.youtube.com/watch?v=${v}`,
		}
		for (const [key, value] of Object.entries(tags)) {
			if (value) args.push("-metadata", `${key}=${value}`)
		}
		args.push(output)

		try {
			execFileSync("ffmpeg", args, { stdio: ["ignore", "pipe", "pipe"] })
			fs.renameSync(output, input)
			console.log(`Tagged ${file}`)
		} catch (error) {
			console.log(`error tagging ${file}: ${String(error).substring(0, 200)}`)
			fs.rmSync(output, { force: true })
		}
	}
}

/**
 * Downloads a video's audio as mp3 (plus its info json) into metadata/<videoId>/ using yt-dlp,
 * then moves finished mp3 files to the music folder. Failed ids are saved to the backup list
 * so they can be retried later. Returns true if the song was downloaded or already existed.
 */
export async function download(v: unknown): Promise<boolean> {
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
		console.log(`error on ${v}: ${String(error).substring(0, 200)}`);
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
	} else {
		// Tag before moving so the music folder only ever receives finished files
		tagMp3(v)
	}
	moveMusics()
	return isSuccess;
}

/**
 * Finds the user's music folder: the MUSIC_DIR env var if set, otherwise the XDG music
 * directory, otherwise ~/Music.
 */
function getMusicsDir(): string {
	const home = os.homedir()
	if (process.env.MUSIC_DIR) return process.env.MUSIC_DIR
	try {
		const dir = execFileSync("xdg-user-dir", ["MUSIC"]).toString().trim()
		if (dir && dir !== home) return dir
	} catch { }
	return path.join(home, "Music")
}

/**
 * Scans every metadata/<videoId>/ folder and moves any mp3 files found into the music folder,
 * creating that folder if needed.
 */
async function moveMusics(): Promise<void> {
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

/**
 * Moves one file from `startLocation` to `endLocation` if it is an mp3 (copy then delete, so it
 * works across filesystems). Other files are ignored; errors are logged, not thrown.
 */
function moveSingleMusic(file: string, startLocation: string, endLocation: string): void {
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

/**
 * Appends a video id to the retry list (musicBackup.txt) unless it is already there.
 */
async function saveBackup(v: string): Promise<void> {
	const musicList = readBackFile();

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

/**
 * Retries every video id in the retry list one by one, then rewrites the list so it only
 * contains the ids that still failed. Logs how many succeeded and which failed.
 */
export async function downloadBackupList(): Promise<void> {
	const musicList = readBackFile();
	if (musicList.length == 0) return;
	if (musicList.length == 1 && musicList[0] == "") return
	const downloadMusics: string[] = [];

	for (let i = 0; i < musicList.length; i++) {
		const v = musicList[i];
		if (!isValidVideoId(v)) continue;
		const hasDownloaded = await download(v);
		if (hasDownloaded) {
			downloadMusics.push(v);
		}
	}

	const latestBackups = readBackFile();
	const difference = latestBackups.filter((x) => !downloadMusics.includes(x));

	console.log(
		`downloaded ${downloadMusics.length} music(s), but ${difference} failed`,
	);
	fs.writeFileSync(
		backupFile,
		difference.join("\n"),
	);
}

/**
 * Reads the retry list file (creating it empty if missing) and returns its lines.
 * An empty file yields [""].
 */
function readBackFile(): string[] {
	if (!fs.existsSync(backupFile)) fs.writeFileSync(backupFile, "");
	const musicsText = fs.readFileSync(backupFile).toString();
	return musicsText.split("\n");
}

// When run directly (node dist/downloader.js): move finished songs and retry the failed ones
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	moveMusics()
	downloadBackupList();
}
