/**
 * Composition only: this is the one file that knows every part. It starts the HTTP server and
 * the three stages, which share nothing but the work folders:
 *
 *   HTTP server → requests/ → download → downloaded/ → gather → gathered/ → tag → music folder
 */
import fsp from "fs/promises";
import { intEnv, stageSettings } from "./core/config.js"
import { indexFile, root } from "./core/paths.js"
import { createDownloadStage } from "./download/downloadStage.js"
import { getDownloadProviders } from "./download/providers/index.js"
import { downloadCover } from "./gather/coverDownload.js"
import { createGatherStage } from "./gather/gatherStage.js"
import { createApp } from "./http/server.js"
import { getMusicsDir, isInLibrary } from "./library/musicLibrary.js"
import { migrateLegacyData, renameOldJobFiles } from "./pipeline/migrate.js"
import { createStageRunner } from "./pipeline/stageRunner.js"
import { makeWorkDirs, workRoot } from "./pipeline/workDirs.js"
import { probeDuration } from "./tag/audioTagger.js"
import { createTagStage } from "./tag/tagStage.js"

const dirs = makeWorkDirs(workRoot)

// The old data belongs to the real work folder only, never to a trial one (WORK_DIR)
if (!process.env.WORK_DIR?.trim()) await migrateLegacyData(root, dirs)
// Song folders from before the files were named after their source get the new names
await renameOldJobFiles(dirs)
// A download interrupted by the last stop left a half-filled scratch folder; it is redone
await fsp.rm(dirs.downloading, { recursive: true, force: true })
await fsp.mkdir(dirs.downloading, { recursive: true })

const stages = [
	createDownloadStage({
		dirs, providers: getDownloadProviders(), isInLibrary, probeDuration,
		timeoutMs: intEnv("DOWNLOAD_TIMEOUT_MS", 600_000, 1000),
		...stageSettings("DOWNLOAD", 5000),
	}),
	createGatherStage({ dirs, probeDuration, downloadCover, ...stageSettings("GATHER", 2000) }),
	createTagStage({ dirs, getMusicDir: getMusicsDir, indexFile, ...stageSettings("TAG", 1000) }),
]
for (const stage of stages) {
	createStageRunner(stage).start()
	console.log(`${stage.name} stage: every ${stage.tickMs} ms, ${stage.maxAttempts} attempt(s) per song`)
}

const port = intEnv("PORT", 8080, 1)
// The extension's own origin; without it every installed Firefox extension may queue songs
const extensionOrigin = process.env.EXTENSION_ORIGIN?.trim().replace(/\/+$/, "") || undefined
// The secret the extension sends; without it any Firefox extension may queue songs
const token = process.env.EXTENSION_TOKEN?.trim() || undefined
if (!token && !extensionOrigin) {
	console.log("EXTENSION_TOKEN is not set: requests from any Firefox extension are accepted (run make token)")
}
// Listen on localhost only, so the server is not reachable from the network
createApp(dirs.requests, { extensionOrigin, token }).listen(port, "127.0.0.1");
console.log("youtube downloader started at port " + port);
