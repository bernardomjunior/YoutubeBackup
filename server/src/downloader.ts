import { execFileSync } from "child_process";
import path from "path";
import fs from "fs";
import fsp from "fs/promises";
import { fileURLToPath } from "url";
import os from "os"
import https from "https"
import { Transform } from "stream"
import { tagMp3 } from "./audioTagger.js"

// Folder of this file (src/ when run with ts tooling, dist/ when compiled)
const here = path.dirname(fileURLToPath(import.meta.url));
// Server root, one level above src/ or dist/
const root = path.resolve(here, "..");

// Prefer the yt-dlp binary installed by scripts/install.sh, fall back to PATH
const localYtDlp = path.join(root, "bin", "yt-dlp");
const yt_dlp = fs.existsSync(localYtDlp) ? localYtDlp : "yt-dlp";
const metadataDir = path.join(root, "metadata");
// Always kept in src/ so the list survives rebuilds of dist/
const backupFile = path.join(root, "src", "musicBackup.txt");

fs.mkdirSync(metadataDir, { recursive: true });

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
	const folder = path.join(metadataDir, v)
	try {
		// Non-recursive mkdir fails with EEXIST if the song was already handled, which also
		// avoids a race between the existence check and the creation
		await fsp.mkdir(folder)
	} catch (error) {
		// EEXIST is the normal "already handled" case; anything else is logged, never thrown
		if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
			console.log(`error creating folder for ${v}: ${String(error).substring(0, 200)}`)
		}
		return
	}
	try {
		await fsp.writeFile(path.join(folder, "data.json"), JSON.stringify(informations, null, 4))
		// Wait for the cover so it can be embedded into the mp3 after the audio download
		if (isAllowedThumbnail(informations.thumbnail)) await downloadImage(informations.thumbnail, path.join(folder, "thumbnail.jpg"))
	} catch (error) {
		// Not fatal: the download can still run, it just lacks the extension's metadata/cover
		console.log(`error saving metadata for ${v}: ${String(error).substring(0, 200)}`)
	}
	download(v).catch((error) => console.log(`error downloading ${v}: ${String(error).substring(0, 200)}`))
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
				if (!buf) { resolve(); return }
				fsp.writeFile(file, buf).catch((err) => console.log(err)).then(() => resolve())
			});
			response.on('error', (err) => { console.log(err); resolve() });
		});
		req.setTimeout(15000, () => req.destroy());
		req.on('error', (err) => { console.log(err); resolve() });
		req.end();
	})
}

/**
 * Downloads a video's audio as mp3 (plus its info json) into metadata/<videoId>/ using yt-dlp,
 * then moves finished mp3 files to the music folder. Failed ids are saved to the backup list
 * so they can be retried later. Returns true if yt-dlp exited successfully (this includes
 * songs that were already downloaded).
 */
export async function download(v: unknown): Promise<boolean> {
	if (!isValidVideoId(v)) return false

	const args = [
		"-f", "ba/b",
		"-x",
		"--audio-format", "mp3",
		"--write-info-json",
		"-P", path.join(metadataDir, v),
		"--", `https://www.youtube.com/watch?v=${v}`,
	];

	// yt-dlp exits with 0 on success (also when the file already exists) and non-zero on
	// failure, which makes execFileSync throw
	let isSuccess = false;
	try {
		execFileSync(yt_dlp, args, { stdio: ["ignore", "pipe", "pipe"] });
		isSuccess = true;
		console.log("Downloaded " + v);
	} catch (error) {
		console.log(`error on ${v}: ${String(error).substring(0, 200)}`);
	}

	if (!isSuccess) {
		await saveBackup(v);
	} else {
		// Tag before moving so the music folder only ever receives finished files
		tagMp3(path.join(metadataDir, v), v)
	}
	await moveMusics()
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
	try {
		const musicsDirPath = getMusicsDir()
		await fsp.mkdir(musicsDirPath, { recursive: true })
		const entries = await fsp.readdir(metadataDir, { withFileTypes: true })
		for (const entry of entries) {
			if (!entry.isDirectory()) continue
			const musicPath = path.join(metadataDir, entry.name)
			for (const file of await fsp.readdir(musicPath)) {
				await moveSingleMusic(file, musicPath, musicsDirPath)
			}
		}
	} catch (error) {
		console.log(`error moving musics: ${String(error).substring(0, 200)}`)
	}
}

/**
 * Moves one file from `startLocation` to `endLocation` if it is an mp3 (copy then delete, so it
 * works across filesystems). Other files are ignored; errors are logged, not thrown.
 */
async function moveSingleMusic(file: string, startLocation: string, endLocation: string): Promise<void> {
	if (!file.endsWith(".mp3")) return
	try {
		// copy+unlink so it also works across filesystems
		const oldMusicPath = path.join(startLocation, file)
		const newMusicPath = path.join(endLocation, file)
		await fsp.copyFile(oldMusicPath, newMusicPath)
		await fsp.unlink(oldMusicPath)
		console.log(`Successfully moved ${file} to musicsFolder`)
	} catch (err) {
		console.log(err)
	}
}

/**
 * Appends a video id to the retry list (musicBackup.txt) unless it is already there.
 */
async function saveBackup(v: string): Promise<void> {
	const musicList = await readBackFile();
	if (musicList.includes(v)) return;

	try {
		await fsp.appendFile(backupFile, v + "\n");
		console.log("saved " + v + " to the retry list");
	} catch (err) {
		console.log(err);
	}
}

/**
 * Retries every video id in the retry list one by one, then rewrites the list so it only
 * contains the ids that still failed. Logs how many succeeded and which failed.
 */
export async function downloadBackupList(): Promise<void> {
	const musicList = await readBackFile();
	if (musicList.length == 0) return;
	const downloadMusics: string[] = [];

	for (const v of musicList) {
		if (!isValidVideoId(v)) continue;
		const hasDownloaded = await download(v);
		if (hasDownloaded) {
			downloadMusics.push(v);
		}
	}

	const latestBackups = await readBackFile();
	const difference = latestBackups.filter((x) => !downloadMusics.includes(x));

	console.log(
		`downloaded ${downloadMusics.length} music(s), but ${difference} failed`,
	);
	// One id per line with a trailing newline, so the next append starts on a fresh line
	await fsp.writeFile(backupFile, difference.map((x) => x + "\n").join(""));
}

/**
 * Reads the retry list file (creating it empty if missing) and returns its ids, one per
 * non-blank line. An empty file yields an empty list.
 */
async function readBackFile(): Promise<string[]> {
	try {
		const text = await fsp.readFile(backupFile, "utf8")
		return text.split("\n").map((line) => line.trim()).filter(Boolean)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") {
			await fsp.writeFile(backupFile, "").catch((err) => console.log(err))
		} else {
			console.log(`error reading retry list: ${String(error).substring(0, 200)}`)
		}
		return []
	}
}

// When run directly (node dist/downloader.js): move finished songs and retry the failed ones
if (process.argv[1] === fileURLToPath(import.meta.url)) {
	try {
		await moveMusics()
		await downloadBackupList()
	} catch (error) {
		console.log(`error running downloader: ${String(error).substring(0, 200)}`)
	}
}
