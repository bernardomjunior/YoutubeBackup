#!/usr/bin/env bash
# Stops and removes the youtube-backup systemd user service.
# Keeps your downloaded music, metadata and the project files.
set -euo pipefail
cd "$(dirname "$(readlink -f "$0")")"

UNIT="$HOME/.config/systemd/user/youtube-backup.service"

systemctl --user disable --now youtube-backup.service 2>/dev/null || true
rm -f "$UNIT"
systemctl --user daemon-reload
systemctl --user reset-failed youtube-backup.service 2>/dev/null || true

# Remove the locally downloaded yt-dlp binary
rm -rf bin

echo "Service removed."
echo "User lingering was left enabled (other services may use it)."
echo "To disable it too: loginctl disable-linger \"\$USER\""
