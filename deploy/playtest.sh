# Shared by open-playtest.sh and close-playtest.sh. The only difference between
# the two HTTPS sites is the auth_basic directive. Keep the password file.
fail() { echo "$*" >&2; exit 1; }
(( EUID != 0 )) || fail "Run as the deployment operator."
(( $# == 0 )) || fail "These commands take no arguments."
cd "$(dirname "${BASH_SOURCE[0]}")/.."
base=/opt/crownfront
site=/etc/nginx/sites-available/crownfront-https.conf
envfile=/etc/crownfront/online.env
exec 9<"$base"
flock -n 9 || fail "Another deployment is in progress."
[[ $(readlink -f /etc/nginx/sites-enabled/crownfront-https.conf) == "$site" && ! -L $site ]] ||
    fail "Check the enabled Crownfront HTTPS site."
origin=$(sudo sed -n 's/^CROWNFRONT_ORIGIN=//p' "$envfile")
[[ $origin =~ ^https://[a-z0-9.-]+$ ]] || fail "Check CROWNFRONT_ORIGIN."
host=${origin#https://}
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
private=$work/private
public=$work/public
# Render in memory so restoring the prompt also works from a read-only checkout.
node --input-type=module - "$host" "$private" "$public" <<'JS'
import { writeFileSync } from "node:fs";
import { render } from "./deploy/render.mjs";
const [, , host, gated, open] = process.argv;
writeFileSync(gated, render(host)["crownfront-https.conf"]);
writeFileSync(open, render(host, "accounts")["crownfront-https.conf"]);
JS
current_gate() {
    if sudo cmp -s "$site" "$private"; then echo private
    elif sudo cmp -s "$site" "$public"; then echo public
    else fail "Custom HTTPS site detected. Review it manually. No configuration overwritten."
    fi
}
state=$(current_gate)

# Check the actual TLS virtual host, with certificate and SNI, via loopback.
https() {
    curl -q --noproxy '*' --resolve "$host:443:127.0.0.1" -sS --max-time 4 "$@"
}
challenge() {
    local code
    code=$(https -D "$work/headers" -o /dev/null -w '%{http_code}' "$origin/") || return 1
    [[ $code == 401 ]] && grep -qi '^WWW-Authenticate: Basic ' "$work/headers"
}
accounts_ready() {
    local endpoint=$1 reply status
    shift
    reply=$("$@" -f "$endpoint/api/auth/session") || return 1
    [[ $reply == '{"session":null,"registration":"invite"}' ||
       $reply == '{"session":null,"registration":"closed"}' ]] || return 1
    status=$("$@" -o /dev/null -w '%{http_code}' -H "Origin: $origin" \
        -H 'Content-Type: application/json' -d '{"settings":null}' "$endpoint/api/practice") || return 1
    [[ $status == 401 ]]
}
upstream_ready() {
    accounts_ready http://127.0.0.1:4317 curl -q --noproxy '*' -sS --max-time 4 -H "Host: $host" \
        -H 'X-Forwarded-Proto: https' -H 'X-Real-IP: 127.0.0.1'
}
public_ready() {
    https -f "$origin/" | grep -F '/client/accounts.js' >/dev/null && accounts_ready "$origin" https
}
wait_for() {
    for attempt in {1..12}; do
        # Old workers can briefly return the previous policy during reload.
        if "$1" 2>"$work/probe-error"; then return 0; fi
        sleep 0.25
    done
    cat "$work/probe-error" >&2
    return 1
}
confirm() {
    local answer
    if ! read -rp "$1 [y/N] " answer || [[ ! $answer =~ ^([yY]|[yY][eE][sS])$ ]]; then
        echo "Cancelled. No settings changed."
        exit 0
    fi
    [[ $(current_gate) == "$state" ]] || fail "HTTPS configuration changed. Run again."
}

# Rename on the same filesystem. A failed open always falls back to private.
# A failed close must never reinstall the public site.
install_site() {
    local pending
    pending=$(sudo mktemp "$site.XXXXXXXX") || return 1
    sudo install -m 0644 "$1" "$pending" && sudo mv -T "$pending" "$site" &&
        sudo nginx -t && sudo systemctl reload nginx
}
recover() {
    trap - EXIT INT TERM HUP
    echo "Open failed. Restoring the Nginx password prompt." >&2
    if install_site "$private" && wait_for challenge; then
        echo "Private playtest restored." >&2
    else
        echo "URGENT: Could not verify the prompt. Check Nginx immediately." >&2
    fi
    rm -rf -- "$work"
    exit 1
}

open_playtest() {
    local release access
    release=$(readlink "$base/current")
    [[ -z $(git status --porcelain) && $release == "$base/releases/$(git rev-parse HEAD)" &&
        -f $release/dist/server/production.js ]] || fail "Use a clean checkout and run bash deploy/update.sh first."
    sudo nginx -t
    sudo test -s /etc/nginx/crownfront.htpasswd &&
        sudo -u www-data test -r /etc/nginx/crownfront.htpasswd || fail "Check the fallback password file."
    sudo cmp -s deploy/systemd/accounts.conf /etc/systemd/system/crownfront.service.d/accounts.conf ||
        fail "Verify the installed accounts override."
    # Accept the old stock environment or the explicit private bootstrap.
    # Restrict the file to plain assignments before editing it with sudo.
    sudo grep -qx 'NODE_ENV=production' "$envfile" &&
        ! sudo grep -qEv '^(NODE_ENV=production|CROWNFRONT_ORIGIN=https://[a-z0-9.-]+|CROWNFRONT_MAX_SPECTATORS=[0-9]+|PORT=4317|CROWNFRONT_ACCESS=(private|accounts)|#.*|)$' "$envfile" ||
        fail "Review the custom online.env before opening."
    access=$(sudo sed -n 's/^CROWNFRONT_ACCESS=//p' "$envfile")
    [[ -z $access || $access == private || $access == accounts ]] || fail "Check CROWNFRONT_ACCESS."
    systemctl is-active --quiet crownfront.service && systemctl is-active --quiet crownfront-backup.timer ||
        fail "Check the game service and backup timer."
    upstream_ready || fail "Expected account sign-in and protected Practice on the local server."
    if [[ $state == public ]]; then
        [[ $access == accounts ]] && public_ready || fail "Public configuration mismatch. Run bash deploy/close-playtest.sh."
        echo "Already open with Crownfront accounts."
        return
    fi
    challenge || fail "Expected the current HTTPS password prompt."
    echo "Anyone will be able to reach $origin. Playing still requires a Crownfront account."
    echo "Future releases must support mandatory accounts, even after closing."
    confirm "Remove the Nginx password prompt?"
    sudo systemctl start crownfront-backup.service
    # Persist across service restarts, even if the accounts drop-in is lost.
    # The running process already enforces accounts. No game restart needed.
    if [[ $access == private ]]; then
        sudo sed -i 's/^CROWNFRONT_ACCESS=private$/CROWNFRONT_ACCESS=accounts/' "$envfile"
    elif [[ -z $access ]]; then
        sudo sed -i '$a CROWNFRONT_ACCESS=accounts' "$envfile"
    fi
    [[ $(sudo sed -n 's/^CROWNFRONT_ACCESS=//p' "$envfile") == accounts ]] && upstream_ready ||
        fail "Account policy verification failed. The Nginx prompt remains enabled."
    trap recover EXIT
    trap 'exit 1' INT TERM HUP
    install_site "$public" && wait_for public_ready || exit 1
    trap - INT TERM HUP
    trap 'rm -rf -- "$work"' EXIT
    echo "Verified $origin with Crownfront sign-in. Registration remains restricted."
}

close_playtest() {
    # Emergency closure does not depend on working accounts, backups or Git.
    if [[ $state == private ]] && challenge; then
        echo "Already private. Verified the Nginx password prompt."
        return
    fi
    echo "Existing WebSockets can remain connected. The game will not restart."
    confirm "Restore the Nginx password prompt at $origin?"
    install_site "$private" && wait_for challenge ||
        fail "Could not verify the prompt. Check sudo nginx -t and nginx.service immediately."
    echo "Verified the Nginx password prompt. Crownfront accounts remain required."
}
