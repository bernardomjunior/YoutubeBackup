#!/usr/bin/env bash
# Shows the youtube-backup service log.
#   logs.sh        follows the new lines from now on (Ctrl+C stops)
#   logs.sh --all  the whole log so far, in a pager

# Stop on errors, unset variables and failures inside pipes
set -euo pipefail

UNIT=youtube-backup.service

case "${1:-}" in
  "")
    # -n 0: no old lines, only what is logged from now on
    exec journalctl --user -u "$UNIT" -n 0 -f
    ;;
  --all)
    exec journalctl --user -u "$UNIT"
    ;;
  *)
    echo "usage: $0 [--all]" >&2
    exit 2
    ;;
esac
