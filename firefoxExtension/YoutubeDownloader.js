var latest_v = 5

function getPageUrl() {
    setTimeout(() => {
        try {
            const queryString = window.location.search
            const urlParams = new URLSearchParams(queryString);
            const v = urlParams.get("v")
            if (latest_v !== v && v != "" && v != null) {
                console.log(v)
                const img = document.querySelector(".middle-controls.ytmusic-player-bar > div:nth-child(1) > img").src
                const title = document.querySelector(".middle-controls.ytmusic-player-bar > div:nth-child(2) > .title").textContent
                const authorsAndAlbumTag = document.querySelectorAll(".middle-controls.ytmusic-player-bar > div:nth-child(2) .subtitle a")
                const authorsAndAlbum = Array.from(authorsAndAlbumTag).map((a) => a.textContent)
                const album = authorsAndAlbum.pop()
                const authors = authorsAndAlbum.join(", ")
                const year = document.querySelector(".middle-controls.ytmusic-player-bar > div:nth-child(2) .subtitle span:last-child").textContent
                request(v, img, title, authors, album, year)
                latest_v = v
            }
        } catch (error) {
            console.log(error)
        }
        getPageUrl()
    }, 1000);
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
