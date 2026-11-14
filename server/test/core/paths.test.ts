import { test, describe } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import os from "os"
import path from "path"
import { isWindows, toolPath } from "../../src/core/paths.js"

describe("toolPath", () => {
	test("a tool in the bin folder is used by its full path (with .exe on Windows)", () => {
		const bin = fs.mkdtempSync(path.join(os.tmpdir(), "bin-"))
		const file = path.join(bin, isWindows ? "tool.exe" : "tool")
		fs.writeFileSync(file, "")
		assert.equal(toolPath("tool", bin), file)
	})
	test("a tool missing from the bin folder is left to PATH", () => {
		const bin = fs.mkdtempSync(path.join(os.tmpdir(), "bin-"))
		assert.equal(toolPath("tool", bin), "tool")
	})
	test("on Windows a file without .exe does not count", { skip: !isWindows }, () => {
		const bin = fs.mkdtempSync(path.join(os.tmpdir(), "bin-"))
		fs.writeFileSync(path.join(bin, "tool"), "")
		assert.equal(toolPath("tool", bin), "tool")
	})
})
