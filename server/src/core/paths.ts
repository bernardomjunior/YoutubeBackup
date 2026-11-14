import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

/**
 * The server root: the nearest folder above this file that holds package.json. This file sits at
 * a different depth in src/, dist/ (the server build) and dist-test/ (the test build).
 */
function findRoot(): string {
	let dir = path.dirname(fileURLToPath(import.meta.url))
	while (!fs.existsSync(path.join(dir, "package.json"))) {
		const parent = path.dirname(dir)
		if (parent === dir) throw new Error("server root not found: no package.json above " + import.meta.url)
		dir = parent
	}
	return dir
}

export const root = findRoot();

// Load server/.env (see .env.example). Real environment variables win over the file, and a
// missing file is fine. This module is imported before anything reads the variables.
try {
	process.loadEnvFile(path.join(root, ".env"));
} catch (error) {
	if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
		console.log(`error reading .env: ${String(error).substring(0, 200)}`);
	}
}

/** True on Windows, where the tools end in .exe and the scripts are PowerShell. */
export const isWindows = process.platform === "win32"

/**
 * A command-line tool: server/bin/<name> (server/bin/<name>.exe on Windows) when it is there,
 * put by the install script or by hand, otherwise the name alone, found on PATH.
 */
export function toolPath(name: string, binDir = path.join(root, "bin")): string {
	const local = path.join(binDir, isWindows ? `${name}.exe` : name)
	return fs.existsSync(local) ? local : name
}

export const ytDlpPath = toolPath("yt-dlp");
export const ffmpegPath = toolPath("ffmpeg");
export const ffprobePath = toolPath("ffprobe");
// The folder of a local ffmpeg, passed to yt-dlp (--ffmpeg-location), which needs it to make the
// mp3; undefined when ffmpeg comes from PATH, where yt-dlp finds it alone
export const ffmpegDir = ffmpegPath === "ffmpeg" ? undefined : path.dirname(ffmpegPath);

// Which song went to which file in the music folder (kept here, not in the music folder).
// INDEX_FILE moves it, to try the server next to a running one.
export const indexFile = process.env.INDEX_FILE?.trim() || path.join(root, "musicIndex.json");
