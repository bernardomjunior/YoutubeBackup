/**
 * What the source says about the audio, in a shape that does not depend on the tool that
 * downloaded it. The names are the ones `parseTrack` reads. Every field is optional.
 */
export interface SourceInfo {
	title?: string             // the video title
	channel?: string
	uploader?: string
	artist?: string            // "A, B" on Topic releases
	artists?: string[]
	album?: string
	track?: string             // the song title, on Topic releases
	release_year?: number
	upload_date?: string       // "YYYYMMDD"
	duration?: number          // seconds
}

export type DownloadResult =
	/** `audioFile` (an mp3) and the optional `thumbnailFile` are inside the folder that was given. */
	| { status: "ok"; audioFile: string; source: SourceInfo; thumbnailFile?: string }
	/** The video can never be downloaded (removed, private): the song is not tried again. */
	| { status: "unavailable"; reason: string }
	/** It may work later (network, rate limit, the tool is broken): counts as one attempt. */
	| { status: "error"; reason: string }

/** One way of turning a YouTube video id into an mp3 file. The download stage knows only this. */
export interface DownloadProvider {
	/** Stable id used in `DOWNLOAD_PROVIDERS` and as the name of its file, e.g. "ytdlp" (ytdlp.json). */
	readonly name: string
	/** False when the tool it needs is missing; the stage then skips it. */
	isAvailable(): boolean
	/**
	 * Downloads the audio of `videoId` into `destDir` (an empty folder it may fill freely).
	 * Never throws: every failure is returned. Must stop when `signal` aborts.
	 */
	download(videoId: string, destDir: string, signal: AbortSignal): Promise<DownloadResult>
}
