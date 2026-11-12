import { test, describe } from "node:test"
import assert from "node:assert/strict"
import fs from "fs"
import path from "path"
import { fileURLToPath } from "url"
import { cleanChannel, cleanTitle, parseTrack, splitArtists, stripStats } from "./trackInfo.js"

// dist/ (compiled) or src/ -> server root -> test/fixtures (static, read-only mock data)
const fixtures = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures")

function readJson(file: string): Record<string, unknown> {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"))
	} catch {
		return {}
	}
}

/** Loads data.json and the info json of one fixture folder (either may be missing or empty). */
function load(id: string) {
	const folder = path.join(fixtures, id)
	const infoFile = fs.readdirSync(folder).find((f) => f.endsWith(".info.json"))
	return {
		data: readJson(path.join(folder, "data.json")),
		info: infoFile ? readJson(path.join(folder, infoFile)) : {},
	}
}

const ids = fs.readdirSync(fixtures)

describe("splitArtists", () => {
	test("splits on the fullwidth comma, comma and semicolon", () => {
		assert.deepEqual(splitArtists("Roberta Campos， Nando Reis"), ["Roberta Campos", "Nando Reis"])
		assert.deepEqual(splitArtists("A, B; C"), ["A", "B", "C"])
	})
	test("splits on feat./ft./featuring", () => {
		assert.deepEqual(splitArtists("Eminem ft. Rihanna"), ["Eminem", "Rihanna"])
		assert.deepEqual(splitArtists("A feat. B"), ["A", "B"])
		assert.deepEqual(splitArtists("A featuring B"), ["A", "B"])
	})
	test("keeps & inside a name", () => {
		assert.deepEqual(splitArtists("Eminem & Rihanna"), ["Eminem & Rihanna"])
	})
	test("drops empty and duplicate names", () => {
		assert.deepEqual(splitArtists("A, , a"), ["A"])
	})
})

describe("stripStats", () => {
	test("removes views and likes", () => {
		assert.equal(stripStats("Bruno Mars, 1.5B views, 8.2M likes"), "Bruno Mars")
		assert.equal(stripStats("Eminem & Rihanna, 1B views, 6.5M likes"), "Eminem & Rihanna")
	})
	test("leaves a plain name alone", () => {
		assert.equal(stripStats("Edith Piaf"), "Edith Piaf")
	})
})

describe("cleanChannel", () => {
	test("removes Topic, VEVO and Official/Officiel", () => {
		assert.equal(cleanChannel("Danni Carlos - Topic"), "Danni Carlos")
		assert.equal(cleanChannel("KatyPerryVEVO"), "KatyPerry")
		assert.equal(cleanChannel("Edith Piaf Officiel"), "Edith Piaf")
		assert.equal(cleanChannel("Bruno Mars Official"), "Bruno Mars")
	})
})

describe("cleanTitle", () => {
	test("drops each video noise word", () => {
		for (const noise of ["Official Video", "Official Music Video", "Audio", "Lyrics", "HD", "4K", "Remastered 2011", "Explicit", "Clean"]) {
			assert.equal(cleanTitle(`Song (${noise})`).title, "Song", noise)
			assert.equal(cleanTitle(`Song [${noise}]`).title, "Song", noise)
		}
	})
	test("cuts a | suffix (ASCII and fullwidth)", () => {
		assert.equal(cleanTitle("Song | Live at the Garden").title, "Song")
		assert.equal(cleanTitle("Song ｜ Worlds 2017 - Team").title, "Song")
	})
	test("keeps meaningful groups", () => {
		for (const keep of ["(Acoustic)", "(Radio Mix)", "(Director's Cut)", "(DJ Cat Bachata Remix)", "(from A Star Is Born)", "(Thème du Parrain)"]) {
			assert.equal(cleanTitle(`Song ${keep}`).title, `Song ${keep}`)
		}
	})
	test("normalizes feat./ft./featuring to (feat. X) and reports X", () => {
		for (const raw of ["Song ft. X", "Song feat. X", "Song featuring X", "Song (ft. X)", "Song [feat. X]", "Song (Official Video) ft. X"]) {
			const cleaned = cleanTitle(raw)
			assert.equal(cleaned.title, "Song (feat. X)", raw)
			assert.equal(cleaned.searchTitle, "Song", raw)
			assert.deepEqual(cleaned.featured, ["X"], raw)
		}
	})
	test("returns versionTag for Remastered YYYY, Explicit and Clean", () => {
		assert.equal(cleanTitle("Song (Remastered 2011)").versionTag, "Remastered 2011")
		assert.equal(cleanTitle("Song (Explicit)").versionTag, "Explicit")
		assert.equal(cleanTitle("Song [Clean]").versionTag, "Clean")
		assert.equal(cleanTitle("Song (Official Video)").versionTag, undefined)
	})
	test("keeps the original text when cleaning leaves nothing", () => {
		assert.equal(cleanTitle("(Official Video)").title, "(Official Video)")
	})
})

// id, title, artists, album, year
const table: Array<[string, string, string[], string, string]> = [
	["-YICuUtkjlg", "Wrecking Ball (Director's Cut)", ["Miley Cyrus"], "", "2013"],
	["1QJI6sPAiOg", "La bohème", ["Charles Aznavour"], "La bohème", "1965"],
	["2-MBfn8XjIU", "Like I'm Gonna Lose You (feat. John Legend)", ["Meghan Trainor", "John Legend"], "", "2015"],
	["AGwBxj14XY4", "WILD", ["Bishop Briggs"], "", "2019"],
	["A_jV1KnpCic", "Na Sua Estante", ["Pitty"], "Anacrônico", "2005"],
	["AzP-Dlek7ZQ", "The One That Got Away (Radio Mix)", ["Katy Perry"], "", "2026"],
	["Cj0hFXT1H6Q", "Rota: Parla piu piano (Thème du Parrain)", ["Roberto Alagna", "Yvan Cassar", "Paris Symphony Orchestra"], "Roberto Alagna - The Sicilian", "2008"],
	["ClU3fctbGls", "What About Us", ["P!NK"], "", "2017"],
	["EHkozMIXZ8w", "The Monster", ["Eminem", "Rihanna"], "", "2013"],
	["HP8Dcp2Bt3w", "Vaitimbora (Acoustic)", ["Mari Froes"], "Vaitimbora", "2025"],
	["I29JUuotXG4", "Epitáfio", ["Titãs"], "A Melhor Banda De Todos Os Tempos Da Última Semana", "2001"],
	["J08WH4-4798", "De Janeiro A Janeiro", ["Roberta Campos", "Nando Reis"], "Varrendo a Lua", "2009"],
	["N_p6WbnKhhY", "Triumph (DJ Cat Bachata Remix)", ["Bishop Briggs"], "", "2024"],
	["NaFd8ucHLuo", "abcdefu", ["GAYLE"], "", "2021"],
	["OpQFFLBMEPI", "Just Give Me a Reason (feat. Nate Ruess)", ["P!nk", "Nate Ruess"], "", "2013"],
	["PSaZmmF19qE", "Reza", ["Rita Lee", "Roberto De Carvalho"], "Reza", "2012"],
	["SZA0Hdua9Y0", "Vilarejo", ["Marisa Monte"], "Infinito Particular", "2020"],
	["VeXvp9X2Vms", "Coisas Que Eu Sei", ["Danni Carlos"], "Música Nova", "2007"],
	["ZZNA6fGNaAk", "My Way", ["Frank Sinatra"], "My Way", "1969"],
	["acvIVA9-FMQ", "Lucky (feat. Colbie Caillat)", ["Jason Mraz", "Colbie Caillat"], "", "2009"],
	["bo_efYhYU2A", "Shallow (from A Star Is Born)", ["Lady Gaga", "Bradley Cooper"], "", "2018"],
	["ekzHIouo8Q4", "When I Was Your Man", ["Bruno Mars"], "", "2013"],
	["fFGtYfnGveM", "Perfidia", ["Andrea Bocelli"], "Pasión", "2012"],
	["fk4BbF7B29w", "Send My Love (To Your New Lover)", ["Adele"], "", "2016"],
	["h5jz8xdpR0M", "River", ["Bishop Briggs"], "", "2016"],
	["hFYL73n7Ktg", "Ainda Gosto Dela", ["Skank"], "Estandarte", "2008"],
	["hPzHz2G0XSI", "La foule", ["Edith Piaf"], "1959", "2011"],
	["lVTYBwK6bO4", "Mais Ninguém", ["Banda do Mar"], "Banda do Mar", "2014"],
	["msKtLAk53LM", "La vie en rose", ["Andrea Bocelli", "Edith Piaf"], "Pasión", "2012"],
	["nZIPnZY4Ofw", "Oitavo Andar", ["Clarice Falcão"], "Clarice Falcão", "2012"],
	["oHWW9ufiVCc", "Bella Ciao", ["Yves Montand"], "Yves Montand Gold", "1962"],
	["pB-5XG-DbAA", "Stay With Me", ["Sam Smith"], "", "2014"],
	["pFoja4b0ZFo", "Go Fuck Yourself", ["Two Feet"], "", ""],
	["r6zIGXun57U", "Legends Never Die (feat. Against The Current)", ["League of Legends", "Against The Current"], "", "2017"],
	["vk6014HuxcE", "Empire State Of Mind (feat. Alicia Keys)", ["JAŸ-Z", "Alicia Keys"], "", "2021"],
]

describe("parseTrack on the saved samples", () => {
	test("the table covers every fixture", () => {
		assert.deepEqual(table.map((row) => row[0]).sort(), [...ids].sort())
	})
	for (const [id, title, artists, album, year] of table) {
		test(id, () => {
			const { data, info } = load(id)
			const parsed = parseTrack(data, info)
			assert.equal(parsed.title, title)
			assert.deepEqual(parsed.artists, artists)
			assert.equal(parsed.album ?? "", album)
			assert.equal(parsed.year ?? "", year)
			assert.equal(parsed.artist, artists.join(", "))
			assert.equal(parsed.albumArtist, artists[0])
		})
	}
})

describe("invariants over every fixture", () => {
	for (const id of ids) {
		test(id, () => {
			const { data, info } = load(id)
			const parsed = parseTrack(data, info)
			assert.ok(parsed.title.length > 0, "title is empty")
			assert.ok(!/official|video/i.test(parsed.title), `noise in title: ${parsed.title}`)
			for (const artist of parsed.artists) {
				assert.ok(!parsed.title.toLowerCase().startsWith(`${artist.toLowerCase()} - `), `title starts with ${artist}`)
				assert.ok(!/views|likes/i.test(artist), `stats in artist: ${artist}`)
			}
			assert.ok(parsed.artists.length > 0, "no artists")
			assert.ok(parsed.year === undefined || /^\d{4}$/.test(parsed.year), `bad year: ${parsed.year}`)
		})
	}
})

describe("stale extension subtitle", () => {
	const stale = ["1QJI6sPAiOg", "Cj0hFXT1H6Q", "fFGtYfnGveM", "oHWW9ufiVCc", "ZZNA6fGNaAk", "fk4BbF7B29w"]
	for (const id of stale) {
		test(id, () => {
			const { data, info } = load(id)
			const expected = table.find((row) => row[0] === id)![2]
			const parsed = parseTrack(data, info)
			assert.deepEqual(parsed.artists, expected)
			const staleArtist = typeof data.author === "string" ? stripStats(data.author) : ""
			if (staleArtist && !expected.includes(staleArtist)) {
				assert.ok(!parsed.artists.includes(staleArtist), `took the stale artist ${staleArtist}`)
			}
		})
	}
})
