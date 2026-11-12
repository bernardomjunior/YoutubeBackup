import { test } from "node:test"
import assert from "node:assert/strict"
import { createThrottle, serviceThrottle } from "../../../src/gather/providers/http.js"

test("a throttle spaces the calls by its interval", async () => {
	const throttle = createThrottle(80)
	const times: number[] = []
	// asked for at the same moment, as two stages or two providers could
	await Promise.all([1, 2, 3].map(async () => {
		await throttle.wait()
		times.push(Date.now())
	}))
	times.sort((a, b) => a - b)
	assert.ok(times[1] - times[0] >= 75, `second call after ${times[1] - times[0]} ms`)
	assert.ok(times[2] - times[1] >= 75, `third call after ${times[2] - times[1]} ms`)
})

test("a service has one throttle, with the interval from <SERVICE>_INTERVAL_MS", () => {
	process.env.TESTSERVICE_INTERVAL_MS = "1234"
	process.env.BADSERVICE_INTERVAL_MS = "soon"
	try {
		const throttle = serviceThrottle("testservice", 500)
		assert.equal(throttle.interval, 1234)
		assert.equal(serviceThrottle("testservice", 999), throttle)
		assert.equal(serviceThrottle("unsetservice", 500).interval, 500)
		// a value that is not a number falls back to the default
		assert.equal(serviceThrottle("badservice", 700).interval, 700)
	} finally {
		delete process.env.TESTSERVICE_INTERVAL_MS
		delete process.env.BADSERVICE_INTERVAL_MS
	}
})
