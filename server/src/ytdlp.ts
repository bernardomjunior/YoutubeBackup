import { execFileSync } from "child_process";
import path from "path";
import { metadataDir, ytDlpPath } from "./paths.js"

/**
 * Runs yt-dlp to download a video's audio as mp3 (plus its info json) into metadata/<videoId>/.
 * yt-dlp exits with 0 on success (also when the file already exists) and non-zero on failure,
 * which makes execFileSync throw. Returns true on success and logs the error and returns
 * false on failure; never throws.
 */
export function downloadAudio(videoId: string): boolean {
	const args = [
		"-f", "ba/b",
		"-x",
		"--audio-format", "mp3",
		"--write-info-json",
		"-P", path.join(metadataDir, videoId),
		"--", `https://www.youtube.com/watch?v=${videoId}`,
	];

	try {
		execFileSync(ytDlpPath, args, { stdio: ["ignore", "pipe", "pipe"] });
		console.log("Downloaded " + videoId);
		return true;
	} catch (error) {
		console.log(`error on ${videoId}: ${String(error).substring(0, 200)}`);
		return false;
	}
}
