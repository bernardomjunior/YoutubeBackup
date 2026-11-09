#!/usr/bin/env bash
# Installs yt-dlp locally and registers a systemd user service that starts at boot.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"
ROOT="$(pwd)"
NODE="$(command -v node)"

command -v ffmpeg >/dev/null || echo "WARNING: ffmpeg not found; install it (e.g. sudo dnf install ffmpeg)"

mkdir -p bin
curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o bin/yt-dlp
chmod +x bin/yt-dlp

npm install --omit=dev

mkdir -p "$HOME/.config/systemd/user"
cat > "$HOME/.config/systemd/user/youtube-backup.service" <<UNIT
[Unit]
Description=YouTube Music backup server
After=network-online.target
Wants=network-online.target

[Service]
WorkingDirectory=$ROOT
ExecStart=$NODE $ROOT/src/main.js
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
UNIT

systemctl --user daemon-reload
systemctl --user enable --now youtube-backup.service
# keep running at boot even without an interactive login
loginctl enable-linger "$USER" || true
echo "Installed. Status: systemctl --user status youtube-backup"
