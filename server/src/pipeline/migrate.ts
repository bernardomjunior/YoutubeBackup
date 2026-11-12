import path from "path";
import fsp from "fs/promises";
import { INFO_FILE, toSourceInfo } from "../download/providers/ytdlp.js"
import { readJson } from "../core/jsonFile.js"
import { AUDIO_FILE, EXTENSION_FILE, SOURCE_THUMBNAIL_FILE, TAGS_FILE, sourceFileName } from "./jobFiles.js"
import type { WorkDirs } from "./workDirs.js"
import { isValidVideoId } from "../core/validation.js"

const exists = (file: string): Promise<boolean> => fsp.access(file).then(() => true, () => false)

/**
 * Moves what the server kept before the stages existed into the work folders. Run once at start;
 * when the old folder and the old list are gone it does nothing.
 *
 * - `metadata/<id>/` of a finished song (no mp3 left) goes to `done/<id>/` as it is.
 * - `metadata/<id>/` that still holds `<id>.mp3` (tagging had failed) becomes a `downloaded/<id>/`
 *   folder, so the gather and tag stages handle it again.
 * - Each id in the retry list `musicBackup.txt` becomes a request, and the list is removed.
 *
 * Nothing is overwritten: a song that already has a folder in the target is left where it is.
 */
export async function migrateLegacyData(serverRoot: string, dirs: WorkDirs): Promise<void> {
	const metadataDir = path.join(serverRoot, "metadata")
	const entries = await fsp.readdir(metadataDir, { withFileTypes: true }).catch(() => [])
	for (const entry of entries) {
		if (!entry.isDirectory() || !isValidVideoId(entry.name)) continue
		const id = entry.name
		const folder = path.join(metadataDir, id)
		try {
			if (await exists(path.join(folder, `${id}.mp3`))) {
				if (await exists(path.join(dirs.downloaded, id))) continue
				const files = await fsp.readdir(folder)
				const infoFile = files.find((f) => f.endsWith(".info.json"))
				const info = infoFile ? await readJson(path.join(folder, infoFile)) : {}
				const data = await readJson(path.join(folder, "data.json"))
				await fsp.writeFile(path.join(folder, sourceFileName("ytdlp")), JSON.stringify({ provider: "ytdlp", ...toSourceInfo(info) }, null, 4))
				await fsp.writeFile(path.join(folder, EXTENSION_FILE), JSON.stringify({ ...data, videoId: id }, null, 4))
				if (infoFile) await fsp.rename(path.join(folder, infoFile), path.join(folder, INFO_FILE))
				if (files.includes(`${id}.jpg`)) await fsp.rename(path.join(folder, `${id}.jpg`), path.join(folder, SOURCE_THUMBNAIL_FILE))
				await fsp.rm(path.join(folder, "tagError.txt"), { force: true })
				await fsp.rename(path.join(folder, `${id}.mp3`), path.join(folder, AUDIO_FILE))
				await fsp.rename(folder, path.join(dirs.downloaded, id))
				console.log(`migrated ${id}: it will be tagged again`)
			} else {
				if (await exists(path.join(dirs.done, id))) continue
				await fsp.rename(folder, path.join(dirs.done, id))
			}
		} catch (error) {
			console.log(`error migrating ${id}: ${String(error).substring(0, 200)}`)
		}
	}
	// Removed only when empty, so nothing that could not be migrated is lost
	await fsp.rmdir(metadataDir).catch(() => { })

	const backupFile = path.join(serverRoot, "src", "musicBackup.txt")
	const list = await fsp.readFile(backupFile, "utf8").catch(() => undefined)
	if (list === undefined) return
	try {
		for (const id of list.split("\n").map((line) => line.trim()).filter(isValidVideoId)) {
			const request = path.join(dirs.requests, `${id}.json`)
			if (!(await exists(request))) await fsp.writeFile(request, JSON.stringify({ videoId: id }, null, 4))
		}
		await fsp.rm(backupFile)
		console.log("migrated the retry list (musicBackup.txt) to requests")
	} catch (error) {
		console.log(`error migrating the retry list: ${String(error).substring(0, 200)}`)
	}
}

/** The earlier names of the files in a song's folder. */
const OLD_NAMES = ["request.json", "source.json", "track.json", "providers.json"]

/**
 * Gives the song folders made before the files were named after their source the new names:
 * request.json → extension.json, source.json → `<provider>.json` (its `provider` field),
 * track.json or providers.json → tags.json and `<id>.info.json` → ytdlp.info.json. Run at every
 * start; a folder that has the new names already is left as it is, and nothing is overwritten.
 */
export async function renameOldJobFiles(dirs: WorkDirs): Promise<void> {
	for (const dir of [dirs.downloaded, dirs.gathered, dirs.done]) {
		const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])
		for (const entry of entries) {
			if (!entry.isDirectory() || !isValidVideoId(entry.name)) continue
			const id = entry.name
			const folder = path.join(dir, id)
			try {
				const files = await fsp.readdir(folder)
				if (!files.some((f) => OLD_NAMES.includes(f) || f === `${id}.info.json`)) continue
				const provider = files.includes("source.json") ? (await readJson(path.join(folder, "source.json"))).provider : undefined
				const renames: [string, string][] = [
					["request.json", EXTENSION_FILE],
					["source.json", sourceFileName(typeof provider === "string" && /^\w+$/.test(provider) ? provider : "ytdlp")],
					["track.json", TAGS_FILE],
					["providers.json", TAGS_FILE],
					[`${id}.info.json`, INFO_FILE],
				]
				for (const [from, to] of renames) {
					if (!files.includes(from) || files.includes(to)) continue
					await fsp.rename(path.join(folder, from), path.join(folder, to))
					files.push(to)
				}
			} catch (error) {
				console.log(`error renaming the files of ${id}: ${String(error).substring(0, 200)}`)
			}
		}
	}
}
