import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import os from "os"
import { metadataDir } from "./paths.js"

const execFileAsync = promisify(execFile)

/**
 * Finds the user's music folder: the MUSIC_DIR env var if set, otherwise the XDG music
 * directory, otherwise ~/Music.
 */
async function getMusicsDir(): Promise<string> {
	const home = os.homedir()
	if (process.env.MUSIC_DIR) return process.env.MUSIC_DIR
	try {
		const { stdout } = await execFileAsync("xdg-user-dir", ["MUSIC"])
		const dir = stdout.trim()
		if (dir && dir !== home) return dir
	} catch { }
	return path.join(home, "Music")
}

/**
 * Scans every metadata/<videoId>/ folder and moves any mp3 files found into the music folder,
 * creating that folder if needed. Errors are logged, never thrown.
 */
export async function moveMusics(): Promise<void> {
	try {
		const musicsDirPath = await getMusicsDir()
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
