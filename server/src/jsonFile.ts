import fsp from "fs/promises";

/** Reads and parses a JSON file, returning an empty object if it is missing or invalid. */
export async function readJson(file: string): Promise<Record<string, unknown>> {
	try {
		const value = JSON.parse(await fsp.readFile(file, "utf8"))
		return value && typeof value === "object" && !Array.isArray(value) ? value : {}
	} catch {
		return {}
	}
}
