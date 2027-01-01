#!/usr/bin/env bash
# One-time opt-in on an existing private playtest. Run as the SSH operator
# after update.sh, from the same clean checkout. Keep the Basic Auth gate.
set -euo pipefail
if (( EUID == 0 )); then echo "Run as the deployment operator." >&2; exit 1; fi
cd "$(dirname "$0")/.."
base=/opt/crownfront
exec 9<"$base"
flock -n 9 || { echo "Another release switch is in progress." >&2; exit 1; }
release=$(readlink "$base/current")
if [[ -n $(git status --porcelain) || $release != "$base/releases/$(git rev-parse HEAD)" ]]; then
    echo "Use a clean checkout and run bash deploy/update.sh first." >&2
    exit 1
fi

units=/etc/systemd/system
dropin=$units/crownfront.service.d/accounts.conf
site=/etc/nginx/sites-available/crownfront-https.conf
db=/var/lib/crownfront/accounts.sqlite
account=crownfront-game
if [[ -f $dropin ]]; then echo "Account configuration already installed. Check service status."; exit 1; fi
origin=$(sudo sed -n 's/^CROWNFRONT_ORIGIN=//p' /etc/crownfront/online.env)
[[ $origin =~ ^https://[a-z0-9.-]+$ ]] || { echo "Check CROWNFRONT_ORIGIN." >&2; exit 1; }
if sudo grep -qE '^(CROWNFRONT_DB|CROWNFRONT_REGISTRATION)=' /etc/crownfront/online.env; then
    echo "Remove conflicting account settings from online.env first." >&2
    exit 1
fi
host=${origin#https://}
node deploy/render.mjs "$host"
cfg=dist/deploy/$host
sudo nginx -t
sudo test -s /etc/nginx/crownfront.htpasswd
[[ $(readlink -f /etc/nginx/sites-enabled/crownfront-https.conf) == "$site" ]] || {
    echo "Check the enabled Crownfront HTTPS site." >&2; exit 1;
}
# Accept the original and the updated stock templates. Never silently
# overwrite a customized site or remove its access controls.
if ! sudo cmp -s "$site" "$cfg/crownfront-https.conf"; then
    legacy=$(mktemp)
    trap 'rm -f -- "$legacy"' EXIT
    sed -e '/^# Only the game/,/^}/d' -e 's/proxy_set_header Cookie $crownfront_cookie;/proxy_set_header Cookie "";/' \
        "$cfg/crownfront-https.conf" > "$legacy"
    if ! sudo diff -B -u "$site" "$legacy"; then
        echo "Custom HTTPS site detected. Review and merge the cookie map and Cookie header manually." >&2
        exit 1
    fi
fi

if ! getent passwd "$account" >/dev/null; then
    sudo useradd --system --user-group --no-create-home --home-dir /var/lib/crownfront --shell /usr/sbin/nologin "$account"
fi
[[ $(getent passwd "$account" | cut -d: -f6,7) == /var/lib/crownfront:/usr/sbin/nologin &&
    $(id -gn "$account") == "$account" ]] || { echo "Unexpected service account." >&2; exit 1; }
sudo install -d -m 0700 -o "$account" -g "$account" /var/lib/crownfront
run_tool() {
    local tool=$1
    shift
    ( cd "$release"; sudo -u "$account" env CROWNFRONT_DB="$db" /usr/bin/node "dist/tools/accounts/$tool" "$@" )
}
if ! sudo test -e "$db" || run_tool maintenance.js empty "$db"; then
    read -rp "New Crownfront administrator username: " admin
    run_tool cli.js bootstrap "$admin"
fi
run_tool maintenance.js check "$db"
echo "Ready to enable invite-only accounts behind Nginx Basic Auth."
echo "Restarting clears live games, rooms and undownloaded replays."
read -rp "Enable accounts and restart Crownfront? [y/N] " answer
if [[ ! $answer =~ ^([yY]|[yY][eE][sS])$ ]]; then
    echo "Cancelled. The database is saved. The running game is unchanged."
    exit 0
fi

sudo install -m 0644 deploy/systemd/crownfront-backup.{service,timer} "$units/"
sudo systemctl daemon-reload
sudo systemctl start crownfront-backup.service
sudo systemctl enable --now crownfront-backup.timer
saved=$(sudo mktemp -d /etc/crownfront/pre-accounts.XXXXXXXX)
sudo cp -p "$site" "$saved/site"
echo "Previous HTTPS site saved in $saved/site"
recover() {
    echo "Account activation failed. Restoring the previous private playtest." >&2
    sudo systemctl disable --now crownfront-backup.timer || true
    sudo cp -p "$saved/site" "$site"
    if sudo test -f "$dropin"; then sudo mv "$dropin" "$saved/accounts.conf"; fi
    sudo systemctl daemon-reload
    sudo systemctl reset-failed crownfront.service || true
    sudo systemctl restart crownfront.service
    sudo nginx -t && sudo systemctl reload nginx
}
trap 'recover' ERR
sudo install -d -m 0755 "$units/crownfront.service.d"
sudo install -m 0644 deploy/systemd/accounts.conf "$dropin"
sudo install -m 0644 "$cfg/crownfront-https.conf" "$site"
sudo nginx -t
sudo systemctl daemon-reload
sudo systemd-analyze verify crownfront.service crownfront-backup.service crownfront-backup.timer
sudo systemctl restart crownfront.service
healthy=false
for attempt in {1..15}; do
    if curl --noproxy '*' -fs --max-time 2 -H "Host: $host" -H 'X-Forwarded-Proto: https' \
        -H 'X-Real-IP: 127.0.0.1' http://127.0.0.1:4317/api/auth/session |
        grep -F '"session":null,"registration":"invite"' >/dev/null; then
        healthy=true
        break
    fi
    sleep 1
done
"$healthy"
sudo systemctl reload nginx
trap - ERR
echo "Accounts enabled. Open $origin and test both sign-ins."
sudo systemctl list-timers crownfront-backup.timer --no-pager
