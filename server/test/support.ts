/** Test helpers: the test data folders, recorded responses and a stub for `fetch` (no network in tests). */
import { mock } from "node:test"
import fs from "fs"
import path from "path"
import { root } from "../src/core/paths.js"

/** server/test/fixtures: one folder per sample video (static, read-only mock data). */
export const fixturesDir = path.join(root, "test", "fixtures")
/** server/test/responses: service responses recorded from the real APIs. */
export const responsesDir = path.join(root, "test", "responses")

/** A recorded service response from server/test/responses/. */
export const fixture = (name: string): unknown => JSON.parse(fs.readFileSync(path.join(responsesDir, name), "utf8"))

export interface RecordedRequest {
	url: URL
	headers: Record<string, string>
}

/**
 * Replaces `fetch` with `handler`, which returns [status, body] for a request. Returns the list of
 * requests made and a function that restores the real `fetch`.
 */
export function stubFetch(handler: (url: URL) => [number, unknown]): { requests: RecordedRequest[]; restore: () => void } {
	const requests: RecordedRequest[] = []
	const stub = mock.method(globalThis, "fetch", async (input: unknown, init?: { headers?: Record<string, string> }) => {
		const url = new URL(String(input))
		requests.push({ url, headers: init?.headers ?? {} })
		const [status, body] = handler(url)
		return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
	})
	return { requests, restore: () => stub.mock.restore() }
}
