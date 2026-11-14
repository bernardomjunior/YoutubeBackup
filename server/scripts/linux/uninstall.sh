#!/usr/bin/env bash
# Stops and removes the youtube-backup systemd user service.
# Keeps your downloaded music, metadata and the project files.

# Stop on errors, unset variables and failures inside pipes
set -euo pipefail

# Go to the server root (two levels above scripts/linux/), resolving symlinks, so `bin/` below is the right folder
cd "$(dirname "$(readlink -f "$0")")/../.."

# Location of the unit file written by install.sh
UNIT="$HOME/.config/systemd/user/youtube-backup.service"

# Stop the service and disable autostart (ignore errors if it was not installed)
systemctl --user disable --now youtube-backup.service 2>/dev/null || true

# Delete the unit file
rm -f "$UNIT"

# Make systemd forget the removed unit
systemctl --user daemon-reload

# Clear any leftover "failed" state (ignore errors if there is none)
systemctl --user reset-failed youtube-backup.service 2>/dev/null || true

# Remove the locally downloaded yt-dlp binary (an ffmpeg put in bin/ by hand is kept)
rm -f bin/yt-dlp

# Final messages
echo "Service removed."
echo "User lingering was left enabled (other services may use it)."
echo "To disable it too: loginctl disable-linger \"\$USER\""
