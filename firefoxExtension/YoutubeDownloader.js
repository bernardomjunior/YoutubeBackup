var latest_v = 5

function getPageUrl() {
    setTimeout(() => {
        try {
            const queryString = window.location.search
            const urlParams = new URLSearchParams(queryString);
            const v = urlParams.get("v")
            if (latest_v !== v && v != "" && v != null) {
                console.log(v)
                const img = largerCover(document.querySelector(".middle-controls.ytmusic-player-bar > div:nth-child(1) > img").src)
                const title = document.querySelector(".middle-controls.ytmusic-player-bar > div:nth-child(2) > .title").textContent.trim()
                const subtitle = document.querySelector(".middle-controls.ytmusic-player-bar > div:nth-child(2) .subtitle").textContent
                const { authors, album, year } = parseSubtitle(subtitle)
                request(v, img, title, authors, album, year)
                latest_v = v
            }
        } catch (error) {
            console.log(error)
        }
        getPageUrl()
    }, 1000);
}

/**
 * Parses the player bar subtitle. Songs look like "Artist • Album • 2006"; other videos look
 * like "Channel • 20M views • 245K likes". The year is only accepted as 4 digits, and the
 * album is only set when a year confirms the subtitle is a song.
 */
function parseSubtitle(text) {
    const parts = text.split("•").map((p) => p.trim()).filter(Boolean)
    let year = ""
    let album = ""
    if (parts.length >= 2 && /^\d{4}$/.test(parts[parts.length - 1])) {
        year = parts.pop()
        if (parts.length >= 2) album = parts.pop()
    }
    return { authors: parts.join(", "), album, year }
}

/**
 * YouTube Music serves tiny covers (e.g. "=w60-h60-l90-rj"); ask for a bigger square one.
 * URLs without a size suffix (ytimg video thumbnails) are returned unchanged.
 */
function largerCover(url) {
    return url.replace(/=w\d+-h\d+/, "=w544-h544")
}

function request(v, thumbnail, title, authors, album, year) {
    // The fetch runs in the background script (extension origin), which is not
    // affected by the page's CSP / mixed-content rules.
    browser.runtime.sendMessage({
        type: "download",
        params: { v, thumbnail, title, author: authors, album, year }
    }).catch((error) => console.log("YoutubeDownloader:", error))
}

getPageUrl()
