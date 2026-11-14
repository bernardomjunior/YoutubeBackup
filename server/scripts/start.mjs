// `npm start`: restarts the background service with the script of this system, linux/restart.sh
// on Linux and windows/restart.ps1 on Windows.
import { spawnSync } from "child_process"
import path from "path"
import { fileURLToPath } from "url"

const dir = path.dirname(fileURLToPath(import.meta.url))
const [command, args] = process.platform === "win32"
	? ["powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(dir, "windows", "restart.ps1")]]
	: [path.join(dir, "linux", "restart.sh"), []]
const result = spawnSync(command, args, { stdio: "inherit" })
if (result.error) throw result.error
process.exit(result.status ?? 1)
