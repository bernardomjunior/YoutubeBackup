import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import { constants } from "fs";
import os from "os"
import { indexFile, metadataDir } from "./paths.js"
import { readJson } from "./jsonFile.js"
import { readIndex, writeIndex, type IndexEntry } from "./musicIndex.js"
import { planMove, type NewSong } from "./naming.js"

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

/** True if the library already holds this video id (and the file is still in the music folder). */
export async function isInLibrary(videoId: string): Promise<boolean> {
	const index = await readIndex(indexFile, await getMusicsDir())
	return index.some((e) => e.videoId === videoId)
}

/**
 * Scans every metadata/<videoId>/ folder and moves each finished song (tagged, with a
 * resolved.json and no tagError.txt) into the music folder, creating that folder if needed.
 * Errors are logged, never thrown.
 */
export async function moveMusics(): Promise<void> {
	try {
		const musicsDirPath = await getMusicsDir()
		await fsp.mkdir(musicsDirPath, { recursive: true })
		const entries = await fsp.readdir(metadataDir, { withFileTypes: true })
		for (const entry of entries) {
			if (!entry.isDirectory()) continue
			try {
				await moveSong(path.join(metadataDir, entry.name), musicsDirPath, indexFile)
			} catch (error) {
				console.log(`error moving ${entry.name}: ${String(error).substring(0, 200)}`)
			}
		}
	} catch (error) {
		console.log(`error moving musics: ${String(error).substring(0, 200)}`)
	}
}

/** Renames without ever replacing: `link` fails if the target exists, unlike `rename`. */
async function renameNoOverwrite(from: string, to: string): Promise<void> {
	await fsp.link(from, to)
	await fsp.unlink(from)
}

const lrcOf = (mp3: string): string => mp3.replace(/\.mp3$/i, ".lrc")

const str = (x: unknown): string | undefined => (typeof x === "string" && x ? x : undefined)

/**
 * Moves one finished song from its metadata folder into the music folder under the name chosen by
 * `planMove`, together with its `.lrc`. Nothing is ever overwritten: if a step fails the error is
 * logged and the mp3 stays in the folder, so the next run retries it. A folder with `tagError.txt`
 * or without `resolved.json` is skipped. `indexFile` is updated after each successful step.
 */
export async function moveSong(folder: string, musicDir: string, indexPath: string): Promise<void> {
	const files = await fsp.readdir(folder)
	if (files.includes("tagError.txt") || !files.includes("resolved.json")) return
	const mp3 = files.find((f) => f.endsWith(".mp3") && !f.startsWith("tagging-"))
	if (!mp3) return
	const lrc = files.find((f) => f.endsWith(".lrc"))

	const resolved = await readJson(path.join(folder, "resolved.json"))
	const title = str(resolved.title)
	if (!title) {
		console.log(`skipping ${folder}: resolved.json has no title`)
		return
	}
	const artists = Array.isArray(resolved.artists) ? resolved.artists : []
	const song: NewSong = {
		videoId: str(resolved.videoId) ?? path.basename(folder),
		title,
		artist: str(artists[0]),
		album: str(resolved.album),
		year: str(resolved.year),
		versionTag: str(resolved.versionTag),
	}
	const source = path.join(folder, mp3)
	const sourceLrc = lrc && path.join(folder, lrc)

	let index = await readIndex(indexPath, musicDir)
	const plan = planMove(song, index, await fsp.readdir(musicDir))

	if (plan.action === "skip-duplicate") {
		await fsp.rm(source, { force: true })
		if (sourceLrc) await fsp.rm(sourceLrc, { force: true })
		console.log(`${song.videoId} is already in the music folder, discarded the new copy`)
		return
	}

	// Rename the existing song first (it fails rather than overwrite); its .lrc follows it
	if (plan.rename) {
		const { entry, to } = plan.rename
		try {
			await renameNoOverwrite(path.join(musicDir, entry.fileName), path.join(musicDir, to))
		} catch (error) {
			console.log(`error renaming ${entry.fileName} to ${to}: ${String(error).substring(0, 200)}`)
			return
		}
		let hasLrc = entry.hasLrc
		if (entry.hasLrc) {
			try {
				await renameNoOverwrite(path.join(musicDir, lrcOf(entry.fileName)), path.join(musicDir, lrcOf(to)))
			} catch (error) {
				hasLrc = false
				console.log(`error renaming ${lrcOf(entry.fileName)}: ${String(error).substring(0, 200)}`)
			}
		}
		index = index.map((e) => (e === entry ? { ...e, fileName: to, hasLrc } : e))
		await writeIndex(indexPath, index)
	}

	// Copy without replacing, record it, then remove the source
	const destination = path.join(musicDir, plan.fileName)
	try {
		await fsp.copyFile(source, destination, constants.COPYFILE_EXCL)
	} catch (error) {
		console.log(`error moving ${mp3} to ${plan.fileName}: ${String(error).substring(0, 200)}`)
		return
	}
	const added: IndexEntry = {
		videoId: song.videoId, fileName: plan.fileName, title: song.title, artist: song.artist,
		album: song.album, year: song.year, versionTag: song.versionTag, hasLrc: false,
	}
	index = [...index, added]
	await writeIndex(indexPath, index)
	await fsp.unlink(source).catch((error) => console.log(`error removing ${source}: ${String(error).substring(0, 200)}`))
	console.log(`Successfully moved ${plan.fileName} to musicsFolder`)

	// The .lrc never blocks the mp3: on failure it stays in the folder and the error is logged
	if (sourceLrc) {
		try {
			await fsp.copyFile(sourceLrc, path.join(musicDir, lrcOf(plan.fileName)), constants.COPYFILE_EXCL)
			await fsp.unlink(sourceLrc)
			await writeIndex(indexPath, index.map((e) => (e === added ? { ...e, hasLrc: true } : e)))
		} catch (error) {
			console.log(`error moving ${lrc}: ${String(error).substring(0, 200)}`)
		}
	}
}
