import { test } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import type { AddressInfo } from "net"
import { createApp, describeSong, isAllowedOrigin, isValidToken, writeRequest } from "../../src/http/server.js"

const ID = "abcdefghijk"
const allowed = { origin: "https://music.youtube.com", "sec-fetch-mode": "cors" }

/** The app listening on a free local port, over an empty requests folder. */
async function start(token?: string) {
	const requestsDir = fs.mkdtempSync(path.join(os.tmpdir(), "requests-"))
	const server = createApp(requestsDir, { token }).listen(0, "127.0.0.1")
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
	/** A CORS preflight, as the browser sends it before a GET with the token header. */
	const preflight = async (origin: string) => {
		const response = await fetch(base, {
			method: "OPTIONS",
			headers: { origin, "access-control-request-method": "GET", "access-control-request-headers": "x-extension-token" },
		})
		return { status: response.status, headers: response.headers }
	}
	return { requestsDir, get, files, preflight, close: () => new Promise((resolve) => server.close(resolve)) }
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

test("a pinned extension origin refuses every other extension", () => {
	const mine = "moz-extension://1b2c3d4e-0000-4000-8000-123456789abc"
	const other = "moz-extension://99999999-0000-4000-8000-123456789abc"
	assert.equal(isAllowedOrigin("https://music.youtube.com", mine), true)
	assert.equal(isAllowedOrigin(mine, mine), true)
	assert.equal(isAllowedOrigin(other, mine), false)
	// not pinned: any extension, but still only well-formed extension origins
	assert.equal(isAllowedOrigin(other), true)
	assert.equal(isAllowedOrigin("moz-extension://x.evil.example"), false)
	assert.equal(isAllowedOrigin("https://music.youtube.com.evil.example"), false)
})

test("with a token set, only requests carrying it are recorded", async () => {
	const { get, files, close } = await start("s3cret")
	try {
		assert.equal((await get({ v: ID })).status, 403)
		assert.equal((await get({ v: ID }, { ...allowed, "x-extension-token": "wrong" })).status, 403)
		assert.deepEqual(await get({ v: ID }, { ...allowed, "x-extension-token": "s3cret" }), { status: 200, body: "ok" })
		assert.deepEqual(await files(), [`${ID}.json`])
	} finally {
		await close()
	}
})

test("describeSong names the id, then the title and author when known", () => {
	assert.equal(describeSong({ videoId: ID, title: "Stay", author: "Zedd" }), `${ID} "Stay" by Zedd`)
	assert.equal(describeSong({ videoId: ID, author: "Zedd" }), `${ID} by Zedd`)
	assert.equal(describeSong({ videoId: ID }), ID)
})

test("the preflight lets an allowed origin send the token header, and refuses others", async () => {
	const { preflight, files, close } = await start("s3cret")
	try {
		const ok = await preflight("https://music.youtube.com")
		assert.equal(ok.status, 204)
		assert.equal(ok.headers.get("access-control-allow-origin"), "https://music.youtube.com")
		assert.match(ok.headers.get("access-control-allow-headers") ?? "", /x-extension-token/i)
		assert.equal((await preflight("https://evil.example")).status, 403)
		// a preflight never records anything
		assert.deepEqual(await files(), [])
	} finally {
		await close()
	}
})

test("isValidToken", () => {
	assert.equal(isValidToken(undefined), true)
	assert.equal(isValidToken("anything"), true)
	assert.equal(isValidToken(undefined, "s3cret"), false)
	assert.equal(isValidToken("", "s3cret"), false)
	assert.equal(isValidToken("s3cre", "s3cret"), false)
	assert.equal(isValidToken("s3cret", "s3cret"), true)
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
