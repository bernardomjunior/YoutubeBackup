import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import type { AddressInfo } from "net"
import { createApp, writeRequest } from "./server.js"

const ID = "abcdefghijk"
const allowed = { origin: "https://music.youtube.com", "sec-fetch-mode": "cors" }

/** The app listening on a free local port, over an empty requests folder. */
async function start() {
	const requestsDir = fs.mkdtempSync(path.join(os.tmpdir(), "requests-"))
	const server = createApp(requestsDir).listen(0, "127.0.0.1")
	await new Promise((resolve) => server.once("listening", resolve))
	const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
	const get = async (query: Record<string, string>, headers: Record<string, string> = allowed) => {
		const response = await fetch(`${base}?${new URLSearchParams(query)}`, { headers })
		return { status: response.status, body: await response.text() }
	}
	/** The request files, once the (not awaited) write has had time to finish. */
	const files = async () => {
		await new Promise((resolve) => setTimeout(resolve, 50))
		return fs.readdirSync(requestsDir).sort()
	}
	return { requestsDir, get, files, close: () => new Promise((resolve) => server.close(resolve)) }
}

test("a song from the extension becomes one request file and nothing else", async () => {
	const { requestsDir, get, files, close } = await start()
	try {
		const reply = await get({ v: ID, title: "Stay", author: "Zedd", thumbnail: "https://lh3.googleusercontent.com/x" })
		assert.deepEqual(reply, { status: 200, body: "ok" })
		assert.deepEqual(await files(), [`${ID}.json`])
		assert.deepEqual(JSON.parse(fs.readFileSync(path.join(requestsDir, `${ID}.json`), "utf8")), {
			videoId: ID, title: "Stay", author: "Zedd", thumbnail: "https://lh3.googleusercontent.com/x",
		})
	} finally {
		await close()
	}
})

test("other origins are refused and invalid ids are ignored", async () => {
	const { get, files, close } = await start()
	try {
		assert.equal((await get({ v: ID }, { origin: "https://evil.example", "sec-fetch-mode": "cors" })).status, 403)
		// no Origin header at all (fetch always sends sec-fetch-mode: cors, so that part cannot be varied here)
		assert.equal((await get({ v: ID }, {})).status, 403)
		assert.deepEqual(await get({ v: "null" }), { status: 200, body: "ignored" })
		assert.deepEqual(await get({ v: "../../etc/pw" }), { status: 200, body: "ignored" })
		assert.deepEqual(await files(), [])
	} finally {
		await close()
	}
})

test("long values are cut", async () => {
	const { requestsDir, get, files, close } = await start()
	try {
		await get({ v: ID, title: "x".repeat(2000) })
		await files()
		assert.equal(JSON.parse(fs.readFileSync(path.join(requestsDir, `${ID}.json`), "utf8")).title.length, 500)
	} finally {
		await close()
	}
})

test("an existing request is never replaced", async () => {
	const requestsDir = fs.mkdtempSync(path.join(os.tmpdir(), "requests-"))
	assert.equal(await writeRequest(requestsDir, { videoId: ID, title: "first" }), true)
	assert.equal(await writeRequest(requestsDir, { videoId: ID, title: "second" }), false)
	assert.deepEqual(fs.readdirSync(requestsDir), [`${ID}.json`])
	assert.equal(JSON.parse(fs.readFileSync(path.join(requestsDir, `${ID}.json`), "utf8")).title, "first")
})
