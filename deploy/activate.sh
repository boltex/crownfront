#!/usr/bin/env bash
# Run as the deployment operator. Only switching the root-owned links and
# restarting the service require sudo. A restart clears in-memory games.
set -euo pipefail
base=/opt/crownfront
if [[ $# -lt 1 || $# -gt 2 || ! $1 =~ ^[0-9a-f]{40}$ ]]; then
    echo "Pass the full Git revision of a staged release." >&2
    exit 2
fi
target=$base/releases/$1
if [[ ! -f $target/dist/server/main.js || ! -f $target/client/index.html || ! -d $target/node_modules/ws ]]; then
    echo "Incomplete release at $target" >&2
    exit 1
fi

# Serialize switches across SSH sessions, including the health check and recovery.
exec 9<"$base"
flock -n 9 || { echo "Another release switch is in progress." >&2; exit 1; }
old=$(readlink "$base/current" || true)
if [[ -n $old && ! $old =~ ^/opt/crownfront/releases/[0-9a-f]{40}$ ]]; then
    echo "Unexpected current release link. Check $base/current." >&2
    exit 1
fi
if [[ $# == 2 && $old != "$base/releases/$2" ]]; then
    echo "The active release changed. Run the command again to review it." >&2
    exit 1
fi
if [[ $target == "$old" ]]; then
    echo "That release is already selected."
    exit 0
fi

# With account mode enabled, never select a legacy binary that could
# silently serve the game without checking sessions. No automatic migrations.
accounts=/etc/systemd/system/crownfront.service.d/accounts.conf
access=$(sudo sed -n 's/^CROWNFRONT_ACCESS=//p' /etc/crownfront/online.env)
if [[ $access == accounts && ( ! -f $accounts || ! -f $target/dist/server/production.js ) ]]; then
    echo "This installation requires the account override and a release with production safeguards." >&2
    exit 1
fi
if [[ -f $accounts ]]; then
    check=$target/dist/tools/accounts/maintenance.js
    [[ -f $check ]] || { echo "Target predates online accounts. Switch cancelled." >&2; exit 1; }
    sudo -u crownfront-game /usr/bin/node "$check" check /var/lib/crownfront/accounts.sqlite
fi
if [[ -n $old ]]; then
    echo "Current: $old"
    echo "Target:  $target"
    echo "Restarting ends all live games and waiting rooms and clears undownloaded replays."
    printf 'Restart Crownfront and switch releases? [y/N] '
    if ! read -r answer || [[ ! $answer =~ ^([yY]|[yY][eE][sS])$ ]]; then
        echo "Cancelled. The running game is unchanged."
        exit 0
    fi
fi

# Read one setting without evaluating the environment file as shell code.
origin=$(sudo sed -n 's/^CROWNFRONT_ORIGIN=//p' /etc/crownfront/online.env)
[[ $origin =~ ^https://[a-z0-9.-]+$ ]] || { echo "Invalid online origin" >&2; exit 1; }
if [[ -f $accounts ]]; then
    sudo systemctl start crownfront-backup.service
fi

set_link() {
    local temp
    temp=$(sudo mktemp -d "$base/.switch.XXXXXXXX")
    sudo ln -s "$2" "$temp/$1"
    sudo mv -Tf "$temp/$1" "$base/$1"
    sudo rmdir "$temp"
}

start_and_check() {
    sudo systemctl restart crownfront.service || return 1
    local path=/ pattern='<title>Crownfront</title>'
    if [[ -f $accounts ]]; then
        path=/api/auth/session
        pattern='"session":null'
    fi
    for attempt in {1..15}; do
        if curl --noproxy '*' -fs --max-time 2 -H "Host: ${origin#https://}" \
            -H 'X-Forwarded-Proto: https' -H 'X-Real-IP: 127.0.0.1' \
            "http://127.0.0.1:4317$path" | grep -F "$pattern" >/dev/null &&
            systemctl is-active --quiet crownfront.service; then
            return 0
        fi
        sleep 1
    done
    return 1
}

set_link current "$target"
if start_and_check; then
    echo "Crownfront started at $target"
    # Only a healthy switch advances the rollback pointer. A rollback swaps
    # the two links, so a second rollback can undo the first.
    if [[ -n $old ]]; then
        set_link previous "$old"
        echo "Saved $old for rollback."
    fi
    exit 0
fi
echo "Startup failed. Check sudo journalctl -u crownfront.service" >&2
if [[ -n $old ]]; then
    set_link current "$old"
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
