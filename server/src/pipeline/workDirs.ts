import path from "path";
import fs from "fs";
import { root } from "../core/paths.js"

/**
 * The folders the stages hand songs through. A stage reads from one folder and delivers to the
 * next with a rename, so a song is always in exactly one of them.
 */
export interface WorkDirs {
	/** `<id>.json` written by the HTTP server: the song to download and what the extension saw. */
	requests: string
	/** The download stage's scratch folders; anything left here after a crash is thrown away. */
	downloading: string
	/** `<id>/` with extension.json, audio.mp3, `<provider>.json` (ytdlp.json) and maybe source-thumbnail.jpg. */
	downloaded: string
	/** `<id>/` with, in addition, tags.json, `metadata/<provider>.json` and maybe cover.jpg and lyrics.lrc. */
	gathered: string
	/** `<id>/` of the songs that reached the music folder (the audit trail, without the mp3). */
	done: string
}

/** Builds the folder set under `base` and creates the folders. */
export function makeWorkDirs(base: string): WorkDirs {
	const dirs: WorkDirs = {
		requests: path.join(base, "requests"),
		downloading: path.join(base, "downloading"),
		downloaded: path.join(base, "downloaded"),
		gathered: path.join(base, "gathered"),
		done: path.join(base, "done"),
	}
	for (const dir of Object.values(dirs)) fs.mkdirSync(dir, { recursive: true })
	return dirs
}

/** `server/work/`, or `WORK_DIR` when set (used to try the server next to a running one). */
export const workRoot = process.env.WORK_DIR?.trim() || path.join(root, "work")
