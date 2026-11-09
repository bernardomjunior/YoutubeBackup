#!/usr/bin/env bash
# Restarts the youtube-backup service; starts it if it is not running.
set -euo pipefail

if [ ! -f "$HOME/.config/systemd/user/youtube-backup.service" ]; then
  echo "Service not installed. Run ./install.sh first." >&2
  exit 1
fi

# `restart` starts the unit when it is stopped, so it covers both cases
systemctl --user restart youtube-backup.service
sleep 1
systemctl --user is-active --quiet youtube-backup.service \
  && echo "youtube-backup is running" \
  || { echo "youtube-backup failed to start; see: journalctl --user -u youtube-backup -n 30" >&2; exit 1; }
