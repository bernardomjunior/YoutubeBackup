/**
 * Composition only: this is the one file that knows every part. It starts the HTTP server and
 * the three stages, which share nothing but the work folders:
 *
 *   HTTP server → requests/ → download → downloaded/ → gather → gathered/ → tag → music folder
 */
import fsp from "fs/promises";
import { intEnv, stageSettings } from "./config.js"
import { indexFile, root } from "./paths.js"
import { probeDuration } from "./audioTagger.js"
import { downloadCover } from "./coverDownload.js"
import { getDownloadProviders } from "./downloadProviders/index.js"
import { createApp } from "./http/server.js"
import { migrateLegacyData } from "./migrate.js"
import { getMusicsDir, isInLibrary } from "./musicLibrary.js"
import { createStageRunner } from "./pipeline/stageRunner.js"
import { makeWorkDirs, workRoot } from "./pipeline/workDirs.js"
import { createDownloadStage } from "./stages/download.js"
import { createGatherStage } from "./stages/gather.js"
import { createTagStage } from "./stages/tag.js"

const dirs = makeWorkDirs(workRoot)

// The old data belongs to the real work folder only, never to a trial one (WORK_DIR)
if (!process.env.WORK_DIR?.trim()) await migrateLegacyData(root, dirs)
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
// Listen on localhost only, so the server is not reachable from the network
createApp(dirs.requests).listen(port, "127.0.0.1");
console.log("youtube downloader started at port " + port);
