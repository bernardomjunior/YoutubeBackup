
getPageUrl()

var latest_v = 5

function getPageUrl() {
    setTimeout(() => {
        const queryString = window.location.search
        const urlParams = new URLSearchParams(queryString);
        const v = urlParams.get("v")
        if (latest_v !== v && v != "") {
            request(v)
            latest_v = v
        }
        getPageUrl()
    }, 1000);
}

function request(v) {
    console.log(v)
    fetch('http://127.0.0.1/?v='+v, {
        method: 'GET',
        mode: 'cors',
        headers: {
            "Accept": "text/plain"
        }
    });
}