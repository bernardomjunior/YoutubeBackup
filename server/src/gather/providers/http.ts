/** Small helpers shared by the providers that talk to a web service (no provider-specific code). */
import { intEnv } from "../../core/config.js"

export type FetchResult =
	| { status: "ok"; data: unknown }
	| { status: "notfound" }
	| { status: "error"; reason: string }

/**
 * GETs a URL and parses the JSON body. A 404 is "notfound"; any other failure (network, timeout,
 * 429, 5xx, bad JSON) is an "error" with a short reason. Never throws.
 */
export async function fetchJson(url: string, signal: AbortSignal, headers: Record<string, string> = {}): Promise<FetchResult> {
	try {
		const response = await fetch(url, { signal, headers: { Accept: "application/json", ...headers } })
		if (response.status === 404) return { status: "notfound" }
		if (!response.ok) return { status: "error", reason: `HTTP ${response.status}` }
		return { status: "ok", data: await response.json() }
	} catch (error) {
		return { status: "error", reason: String(error).substring(0, 200) }
	}
}

/** Treats a service response as untrusted: a trimmed string capped at `max` characters, else undefined. */
export function clean(x: unknown, max = 500): string | undefined {
	if (typeof x !== "string") return undefined
	const text = x.trim().slice(0, max).trim()
	return text || undefined
}

export const asRecord = (x: unknown): Record<string, unknown> | undefined =>
	x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : undefined

export const asArray = (x: unknown): unknown[] => (Array.isArray(x) ? x : [])

/** A positive whole number from a number or a numeric string, else undefined. */
export function positiveInt(x: unknown): number | undefined {
	const n = typeof x === "string" && /^\d+$/.test(x.trim()) ? Number(x) : x
	return typeof n === "number" && Number.isInteger(n) && n > 0 ? n : undefined
}

/** The first 4-digit year of a date such as "2014-04-14T12:00:00Z" or "2014", else undefined. */
export const yearOf = (date: unknown): string | undefined => (typeof date === "string" ? date.match(/^\d{4}/)?.[0] : undefined)

export interface Throttle {
	interval: number
	wait(): Promise<void>
}

/** Spaces out requests to one service: `wait()` resolves at least `interval` ms after the previous slot. */
export function createThrottle(interval: number): Throttle {
	let nextSlot = 0
	return {
		interval,
		async wait(): Promise<void> {
			const now = Date.now()
			const slot = Math.max(now, nextSlot)
			nextSlot = slot + this.interval
			if (slot > now) await new Promise((resolve) => setTimeout(resolve, slot - now))
		},
	}
}

const throttles = new Map<string, Throttle>()

/**
 * The one throttle of an outside service, shared by everything that calls it. Its interval is
 * `<SERVICE>_INTERVAL_MS` (e.g. `DEEZER_INTERVAL_MS`), or `fallbackMs`. Every request to an
 * outside server must wait on one of these first.
 */
export function serviceThrottle(service: string, fallbackMs: number): Throttle {
	let throttle = throttles.get(service)
	if (!throttle) {
		throttle = createThrottle(intEnv(`${service.toUpperCase()}_INTERVAL_MS`, fallbackMs))
		throttles.set(service, throttle)
	}
	return throttle
}

/** Turns every wait off. Only for tests, which never reach a real service. */
export function disableThrottles(): void {
	for (const throttle of throttles.values()) throttle.interval = 0
}
