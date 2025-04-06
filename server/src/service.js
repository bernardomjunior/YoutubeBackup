import { Service } from 'node-windows'
import { fileURLToPath } from "url";

const arg = process.argv

var svc = new Service({
    name: 'Node youtubeDownload Service',
    description: 'runs with the firefox extension',
    script: 'C:\\Projects\\YoutubeBackup\\server\\src\\main.js'
});

if (
    process.env.ACCOUNT !== undefined &&
    process.env.PASSWORD !== undefined
) {
    svc.logOnAs.account = process.env.ACCOUNT;
    svc.logOnAs.password = process.env.PASSWORD;
}


svc.on('install', function () {
    svc.start();
});

if (arg[1] === fileURLToPath(import.meta.url)) {
    if (arg.includes("install")) {
        svc.install()
    } else if (arg.includes("uninstall")) {
        svc.uninstall()
    } else if (arg.includes("start")) {
        svc.start()
    } else if (arg.includes("stop")) {
        svc.stop()
    }
}