import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import fsp from "fs/promises";
import { constants } from "fs";
import os from "os"
import { indexFile } from "../core/paths.js"
import { LRC_FILE, TAGGED_FILE, TRACK_FILE } from "../pipeline/jobFiles.js"
import { readJson } from "../core/jsonFile.js"
import { readIndex, writeIndex, type IndexEntry } from "./musicIndex.js"
import { planMove, type NewSong } from "./naming.js"

const execFileAsync = promisify(execFile)

/**
 * Finds the user's music folder: the MUSIC_DIR env var if set, otherwise the XDG music
 * directory, otherwise ~/Music.
 */
export async function getMusicsDir(): Promise<string> {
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

/** Renames without ever replacing: `link` fails if the target exists, unlike `rename`. */
async function renameNoOverwrite(from: string, to: string): Promise<void> {
	await fsp.link(from, to)
	await fsp.unlink(from)
}

const lrcOf = (mp3: string): string => mp3.replace(/\.mp3$/i, ".lrc")

const str = (x: unknown): string | undefined => (typeof x === "string" && x ? x : undefined)

/**
 * Moves one tagged song (tagged.mp3, described by track.json) from its folder into the music
 * folder under the name chosen by `planMove`, together with lyrics.lrc. Nothing is ever
 * overwritten. `indexPath` is updated after each successful step.
 *
 * Returns true when the mp3 has left the folder: it was moved, or it was a duplicate and was
 * discarded. Returns false when it is still there (no tagged.mp3 or track.json, or a step
 * failed and was logged), so the caller can try again later.
 */
export async function moveSong(folder: string, musicDir: string, indexPath: string): Promise<boolean> {
	const files = await fsp.readdir(folder)
	if (!files.includes(TRACK_FILE) || !files.includes(TAGGED_FILE)) return false
	const mp3 = TAGGED_FILE
	const lrc = files.includes(LRC_FILE) ? LRC_FILE : undefined

	const resolved = await readJson(path.join(folder, TRACK_FILE))
	const title = str(resolved.title)
	if (!title) {
		console.log(`skipping ${folder}: ${TRACK_FILE} has no title`)
		return false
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
		return true
	}

	// Rename the existing song first (it fails rather than overwrite); its .lrc follows it
	if (plan.rename) {
		const { entry, to } = plan.rename
		try {
			await renameNoOverwrite(path.join(musicDir, entry.fileName), path.join(musicDir, to))
		} catch (error) {
			console.log(`error renaming ${entry.fileName} to ${to}: ${String(error).substring(0, 200)}`)
			return false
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
		console.log(`error moving ${song.videoId} to ${plan.fileName}: ${String(error).substring(0, 200)}`)
		return false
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
			console.log(`error moving the lyrics of ${song.videoId}: ${String(error).substring(0, 200)}`)
		}
	}
	return true
}
