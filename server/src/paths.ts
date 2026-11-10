import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

// Folder of this file (src/ when run with ts tooling, dist/ when compiled)
const here = path.dirname(fileURLToPath(import.meta.url));
// Server root, one level above src/ or dist/
export const root = path.resolve(here, "..");

// Prefer the yt-dlp binary installed by scripts/install.sh, fall back to PATH
const localYtDlp = path.join(root, "bin", "yt-dlp");
export const ytDlpPath = fs.existsSync(localYtDlp) ? localYtDlp : "yt-dlp";

// Where each song's data.json, thumbnail, info json and (temporarily) mp3 are kept
export const metadataDir = path.join(root, "metadata");
// Which song went to which file in the music folder (kept here, not in the music folder)
export const indexFile = path.join(root, "musicIndex.json");
// Always kept in src/ so the list survives rebuilds of dist/
export const backupFile = path.join(root, "src", "musicBackup.txt");

fs.mkdirSync(metadataDir, { recursive: true });
