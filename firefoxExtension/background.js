const SERVER = "http://127.0.0.1:8080/"
// From token.js (written by `make token`, ignored by git); missing when no token was made
const TOKEN = typeof EXTENSION_TOKEN === "string" ? EXTENSION_TOKEN : ""

browser.runtime.onMessage.addListener((message) => {
    if (!message || message.type !== "download") return
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(message.params)) {
        query.set(key, value == null ? "" : String(value))
    }
    return fetch(SERVER + "?" + query.toString(), {
        method: "GET",
        mode: "cors",
        headers: TOKEN ? { "Accept": "text/plain", "X-Extension-Token": TOKEN } : { "Accept": "text/plain" }
    }).then((response) => response.text())
      .catch((error) => console.log("YoutubeDownloader request failed:", error))
})
