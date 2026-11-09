#!/usr/bin/env bash
# Installs yt-dlp locally and registers a systemd user service that starts at boot.

# Stop on errors, unset variables and failures inside pipes
set -euo pipefail

# Go to the server root (parent of scripts/), resolving symlinks, so the script works from any directory
cd "$(dirname "$(readlink -f "$0")")/.."

# Remember the server root and the absolute path of node for the service file
ROOT="$(pwd)"
NODE="$(command -v node)"

# Warn (but keep going) if ffmpeg is missing; yt-dlp needs it for audio conversion
command -v ffmpeg >/dev/null || echo "WARNING: ffmpeg not found; install it (e.g. sudo dnf install ffmpeg)"

# Download the latest yt-dlp release into bin/ and make it executable
mkdir -p bin
curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o bin/yt-dlp
chmod +x bin/yt-dlp

# Install dependencies (dev ones too, since TypeScript is needed to build)
npm install

# Compile the TypeScript sources in src/ into dist/
npm run build

# Write the systemd user unit that runs the server
mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/youtube-backup.service" <<UNIT
[Unit]
Description=YouTube Music backup server
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$ROOT
ExecStart=$NODE $ROOT/dist/main.js
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

# Make systemd read the new unit, then enable it at login/boot and start it now
systemctl --user daemon-reload
systemctl --user enable --now youtube-backup.service

# Keep the service running at boot even without an interactive login
loginctl enable-linger "$USER" || true

# Tell the user how to check the service
echo "Installed. Status: systemctl --user status youtube-backup"
