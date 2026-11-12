import path from "path";
import fsp from "fs/promises";
import { toSourceInfo } from "./downloadProviders/ytdlp.js"
import { readJson } from "./jsonFile.js"
import { AUDIO_FILE, REQUEST_FILE, SOURCE_FILE, SOURCE_THUMBNAIL_FILE } from "./pipeline/jobFiles.js"
import type { WorkDirs } from "./pipeline/workDirs.js"
import { isValidVideoId } from "./validation.js"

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
				await fsp.writeFile(path.join(folder, SOURCE_FILE), JSON.stringify({ provider: "ytdlp", ...toSourceInfo(info) }, null, 4))
				await fsp.writeFile(path.join(folder, REQUEST_FILE), JSON.stringify({ ...data, videoId: id }, null, 4))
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
