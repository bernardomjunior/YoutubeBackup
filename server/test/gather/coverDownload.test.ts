import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import { downloadCover } from "../../src/gather/coverDownload.js"

const ALLOWED = "https://lh3.googleusercontent.com/cover"
const image = () => new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } })
const redirect = (location: string) => new Response(null, { status: 302, headers: { location } })

/** Runs downloadCover with `fetch` answering from `routes`; returns the result and the URLs requested. */
async function run(routes: Record<string, () => Response>) {
	const requested: string[] = []
	const realFetch = globalThis.fetch
	globalThis.fetch = (async (input: string | URL | Request) => {
		const url = String(input)
		requested.push(url)
		return routes[url]?.() ?? new Response(null, { status: 404 })
	}) as typeof fetch
	try {
		const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cover-")), "cover.jpg")
		return { ok: await downloadCover(ALLOWED, file), requested }
	} finally {
		globalThis.fetch = realFetch
	}
}

test("a redirect to an allowed host is followed", async () => {
	const next = "https://i.ytimg.com/vi/x/hq.jpg"
	const { ok, requested } = await run({ [ALLOWED]: () => redirect(next), [next]: image })
	assert.equal(ok, true)
	assert.deepEqual(requested, [ALLOWED, next])
})

test("a redirect to a host that is not allowed is never requested", async () => {
	const inside = "http://127.0.0.1:9000/admin"
	const { ok, requested } = await run({ [ALLOWED]: () => redirect(inside), [inside]: image })
	assert.equal(ok, false)
	assert.deepEqual(requested, [ALLOWED])
})

test("an endless redirect loop gives up", async () => {
	const { ok, requested } = await run({ [ALLOWED]: () => redirect(ALLOWED) })
	assert.equal(ok, false)
	assert.equal(requested.length, 6)
})
