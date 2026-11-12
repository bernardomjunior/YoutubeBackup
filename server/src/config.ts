// Importing paths.js loads server/.env, so every variable below already sees the file's values
import "./paths.js"

/**
 * A whole number from an environment variable. A missing, non-numeric or too small value gives
 * `fallback` (a bad value is logged, so a typo in .env does not go unnoticed).
 */
export function intEnv(name: string, fallback: number, min = 0): number {
	const raw = process.env[name]?.trim()
	if (!raw) return fallback
	const value = Number(raw)
	if (Number.isInteger(value) && value >= min) return value
	console.log(`${name}="${raw}" is not a whole number of at least ${min}, using ${fallback}`)
	return fallback
}

/** How often a stage runs (one song per tick at most) and how often it tries one song. */
export interface StageSettings {
	tickMs: number
	maxAttempts: number
}

const MIN_TICK_MS = 100

/** Settings of one stage: `<PREFIX>_TICK_MS` and `<PREFIX>_MAX_ATTEMPTS`. */
export function stageSettings(prefix: string, defaultTickMs: number, defaultMaxAttempts = 3): StageSettings {
	return {
		tickMs: intEnv(`${prefix}_TICK_MS`, defaultTickMs, MIN_TICK_MS),
		maxAttempts: intEnv(`${prefix}_MAX_ATTEMPTS`, defaultMaxAttempts, 1),
	}
}
