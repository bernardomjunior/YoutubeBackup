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

// Prefer the yt-dlp binary installed by scripts/install.sh, fall back to PATH
const localYtDlp = path.join(root, "bin", "yt-dlp");
export const ytDlpPath = fs.existsSync(localYtDlp) ? localYtDlp : "yt-dlp";

// Which song went to which file in the music folder (kept here, not in the music folder).
// INDEX_FILE moves it, to try the server next to a running one.
export const indexFile = process.env.INDEX_FILE?.trim() || path.join(root, "musicIndex.json");
