#!/usr/bin/env bash
# Run from the server checkout as the deployment operator. The checkout can
# be ahead of the live release after a cancelled update or a rollback.
set -euo pipefail

update() {
    cd "$(dirname "$0")/.."
    if [[ $(git branch --show-current) != master || -n $(git status --porcelain) ]]; then
        echo "Use a clean master checkout. Check git status before retrying." >&2
        exit 1
    fi
    local current target
    current=$(readlink /opt/crownfront/current) || {
        echo "No active release. Follow the first installation in deploy/README.md." >&2
        exit 1
    }
    [[ $current =~ ^/opt/crownfront/releases/[0-9a-f]{40}$ ]] || {
        echo "Unexpected current release link." >&2
        exit 1
    }
    current=${current##*/}

    git fetch origin master
    target=$(git rev-parse --verify 'FETCH_HEAD^{commit}')
    if ! git merge-base --is-ancestor HEAD "$target"; then
        echo "Local master has commits outside origin/master. No changes applied." >&2
        exit 1
    fi
    git merge --ff-only "$target"
    if [[ $current == "$target" ]]; then
        echo "Crownfront is already running ${target:0:12}. No restart needed."
        return
    fi

    echo "Current release: ${current:0:12}"
    echo "Latest release:  ${target:0:12}"
    git --no-pager log --oneline "$current..$target"
    if ! git diff --quiet "$current" "$target" -- deploy/; then
        echo "Deployment files changed. Review them before activating."
        git --no-pager diff --stat "$current" "$target" -- deploy/
        echo "Installed Nginx, systemd and environment settings stay unchanged."
    fi

    bash deploy/stage.sh
    bash deploy/activate.sh "$target" "$current"
}

# Parse the whole function before Git updates this file on disk.
update
