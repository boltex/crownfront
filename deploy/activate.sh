#!/usr/bin/env bash
# Run as the deployment operator. Only switching the root-owned links and
# restarting the service require sudo. A restart clears in-memory games.
set -euo pipefail
base=/opt/crownfront
if [[ $# != 1 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
    echo "Pass the full Git revision of a staged release." >&2
    exit 2
fi
target=$base/releases/$1
if [[ ! -f $target/dist/server/main.js || ! -f $target/client/index.html || ! -d $target/node_modules/ws ]]; then
    echo "Incomplete release at $target" >&2
    exit 1
fi

# Read one setting without evaluating the environment file as shell code.
origin=$(sudo sed -n 's/^CROWNFRONT_ORIGIN=//p' /etc/crownfront/online.env)
[[ $origin =~ ^https://[a-z0-9.-]+$ ]] || { echo "Invalid online origin" >&2; exit 1; }
old=$(readlink "$base/current" || true)
if [[ -n $old && ! $old =~ ^/opt/crownfront/releases/[0-9a-f]{40}$ ]]; then
    echo "Unexpected current release link. Check $base/current." >&2
    exit 1
fi
if [[ $target == "$old" ]]; then
    echo "That release is already selected."
    exit 0
fi

switch_to() {
    local temp
    temp=$(sudo mktemp -d "$base/.switch.XXXXXXXX")
    sudo ln -s "$1" "$temp/current"
    sudo mv -Tf "$temp/current" "$base/current"
    sudo rmdir "$temp"
}

start_and_check() {
    sudo systemctl restart crownfront.service || return 1
    for attempt in {1..15}; do
        if curl --noproxy '*' -fs --max-time 2 -H "Host: ${origin#https://}" \
            -H 'X-Forwarded-Proto: https' -H 'X-Real-IP: 127.0.0.1' \
            http://127.0.0.1:4317/ | grep '<title>Crownfront</title>' >/dev/null &&
            systemctl is-active --quiet crownfront.service; then
            return 0
        fi
        sleep 1
    done
    return 1
}

echo "Previous release ${old:-none}"
switch_to "$target"
if start_and_check; then
    echo "Crownfront started at $target"
    exit 0
fi
echo "Startup failed. Check sudo journalctl -u crownfront.service" >&2
if [[ -n $old ]]; then
    switch_to "$old"
    sudo systemctl reset-failed crownfront.service || true
    if start_and_check; then
        echo "Restored $old" >&2
    else
        echo "Previous release failed to start. Check the service and environment." >&2
    fi
else
    sudo systemctl stop crownfront.service
    echo "No previous release. Fix the configuration and start the service manually." >&2
fi
exit 1
