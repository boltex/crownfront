#!/usr/bin/env bash
# Build the checked-out commit in a fresh directory as an ordinary user.
# Never run npm, including tests, as root or in the active service directory.
set -euo pipefail
if (( EUID == 0 )); then echo "Run as a non-root deployment operator." >&2; exit 1; fi
cd "$(git rev-parse --show-toplevel)"
revision=$(git rev-parse --verify HEAD)
base=/opt/crownfront/releases
if [[ -e $base/$revision ]]; then
    echo "Already staged $revision"
    exit 0
fi
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
git archive "$revision" | tar -x -C "$work"
cd "$work"
npm ci --ignore-scripts --no-audit --no-fund
npm test
npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# Publish only after a complete copy. Keep the network trial runner for
# local measurements on the target VPS, outside the HTTP asset allowlist.
sudo install -d -m 0755 "$base"
stage=$(sudo mktemp -d "$base/.stage.XXXXXXXX")
sudo mkdir "$stage/dist" "$stage/client"
sudo cp -R dist/{client,server,shared,tools} "$stage/dist/"
sudo cp client/*.html client/*.css client/*.svg "$stage/client/"
sudo cp -R package.json node_modules "$stage/"
sudo chmod -R a+rX,go-w "$stage"
sudo mv -T "$stage" "$base/$revision"
echo "Staged $revision"
