#!/usr/bin/env bash
# Restarts the youtube-backup service; starts it if it is not running.

# Stop on errors, unset variables and failures inside pipes
set -euo pipefail

# Abort if the service was never installed
if [ ! -f "$HOME/.config/systemd/user/youtube-backup.service" ]; then
  echo "Service not installed. Run scripts/linux/install.sh first." >&2
  exit 1
fi

# Rebuild from the TypeScript sources so the restart picks up code changes
(cd "$(dirname "$(readlink -f "$0")")/../.." && npm run build)

# `restart` starts the unit when it is stopped, so it covers both cases
systemctl --user restart youtube-backup.service

# Give the server a moment to start (or crash) before checking it
sleep 1

# Report success, or point to the logs and exit with an error if it is not active
systemctl --user is-active --quiet youtube-backup.service \
  && echo "youtube-backup is running" \
  || { echo "youtube-backup failed to start; see: journalctl --user -u youtube-backup -n 30" >&2; exit 1; }
