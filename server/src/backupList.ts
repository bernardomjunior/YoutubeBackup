import fsp from "fs/promises";
import { backupFile } from "./paths.js"
import { isValidVideoId } from "./validation.js"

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

/**
 * Appends a video id to the retry list (musicBackup.txt) unless it is already there.
 */
export async function saveBackup(v: string): Promise<void> {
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
 * Retries every video id in the retry list one by one with `download` (passed in so this
 * module does not depend on the downloader), then rewrites the list so it only contains the
 * ids that still failed. Logs how many succeeded and which failed.
 */
export async function retryBackupList(download: (v: string) => Promise<boolean>): Promise<void> {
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
