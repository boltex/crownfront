#!/usr/bin/env bash
# Rollback works offline and leaves the checkout ready for the next update.
set -euo pipefail
base=/opt/crownfront
current=$(readlink "$base/current" || true)
previous=$(readlink "$base/previous" || true)
if [[ ! $current =~ ^/opt/crownfront/releases/[0-9a-f]{40}$ ]]; then
    echo "Missing or invalid current release link." >&2
    exit 1
fi
if [[ ! $previous =~ ^/opt/crownfront/releases/[0-9a-f]{40}$ || $previous == "$current" ]]; then
    echo "No previous release recorded. The first successful update saves one." >&2
    exit 1
fi

echo "Rolling back the application only. Server configuration stays unchanged."
bash "$(dirname "$0")/activate.sh" "${previous##*/}" "${current##*/}"
