import { execFile } from "child_process";
import { promisify } from "util";
import path from "path";
import { metadataDir, ytDlpPath } from "./paths.js"

const execFileAsync = promisify(execFile)

/**
 * Runs yt-dlp to download a video's audio as mp3 (plus its info json) into metadata/<videoId>/.
 * yt-dlp exits with 0 on success (also when the file already exists) and non-zero on failure,
 * which makes execFile reject. Resolves true on success; logs the error and resolves false
 * on failure, so it never rejects.
 */
export async function downloadAudio(videoId: string): Promise<boolean> {
	const args = [
		"-f", "ba/b",
		"-x",
		"--audio-format", "mp3",
		"--write-info-json",
		"-P", path.join(metadataDir, videoId),
		"--", `https://www.youtube.com/watch?v=${videoId}`,
	];

	try {
		await execFileAsync(ytDlpPath, args, { maxBuffer: 16 * 1024 * 1024 });
		console.log("Downloaded " + videoId);
		return true;
	} catch (error) {
		console.log(`error on ${videoId}: ${String(error).substring(0, 200)}`);
		return false;
	}
}
