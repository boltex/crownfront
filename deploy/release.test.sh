#!/usr/bin/env bash
# Exercise the operator commands with real Git checkouts and release links.
# All paths and service calls are isolated from the machine running the test.
set -euo pipefail
cd "$(dirname "$0")"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
export work MSYS=winsymlinks:sys
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME=Test GIT_COMMITTER_NAME=Test
export GIT_AUTHOR_EMAIL=test@example.org GIT_COMMITTER_EMAIL=test@example.org
origin=$work/origin
git init -q -b master "$origin"
mkdir "$origin/deploy"
for script in update rollback activate; do
    sed -e 's|/opt/crownfront|$work/server|g' -e 's|/etc/systemd/system/crownfront.service.d/accounts.conf|$work/accounts.conf|' \
        "$script.sh" > "$origin/deploy/$script.sh"
done
cat > "$origin/deploy/stage.sh" <<'EOF'
set -eu
dir=$work/server/releases/$(git rev-parse HEAD)
[[ -d $dir ]] && exit 0
[[ ! -e fail-tests ]] || exit 1
mkdir -p "$dir"/{dist/server,client,node_modules/ws}
touch "$dir/dist/server/main.js" "$dir/client/index.html"
EOF

sudo() {
    case "$1" in
        sed) if [[ $3 == *CROWNFRONT_ACCESS* ]]; then echo "${test_access:-}"; else echo https://play.example.org; fi ;;
        -u) [[ $2 == crownfront-game && $5 == check && ! -f $work/incompatible ]] ;;
        mktemp|ln|mv|rmdir|systemctl) "$@" ;;
        *) return 1 ;;
    esac
}
systemctl() {
    if [[ $1 == start && $2 == crownfront-backup.service ]]; then
        [[ ! -f $work/backup-failure ]] || return 1
        touch "$work/backed-up"
    fi
    if [[ $1 == restart ]]; then
        readlink "$work/server/current" >> "$work/restarts"
    fi
}
curl() {
    [[ ! -f $work/server/current/unhealthy ]] || return 1
    if [[ ${!#} == */api/auth/session ]]; then
        echo '{"session":null,"registration":"invite"}'
        return
    fi
    echo '<title>Crownfront</title>'
}
sleep() { :; }
export -f sudo systemctl curl sleep
# Git Bash lacks util-linux. Ubuntu exercises the actual lock.
if ! command -v flock >/dev/null; then
    flock() { :; }
    export -f flock
fi

commit() {
    git -C "$origin" add .
    git -C "$origin" commit -qm "$1"
    git -C "$origin" rev-parse HEAD
}
expect_failure() {
    if "$@"; then echo "Unexpected success: $*" >&2; exit 1; fi
}
check() {
    [[ $(readlink "$work/server/current") == "$work/server/releases/$1" ]]
    [[ $(wc -l < "$work/restarts") -eq $2 ]]
    if [[ $# == 3 ]]; then
        [[ $(readlink "$work/server/previous") == "$work/server/releases/$3" ]]
    else
        [[ ! -L $work/server/previous ]]
    fi
}

first=$(commit initial)
git clone -q "$origin" "$work/operator"
cd "$work/operator"
bash deploy/stage.sh
bash deploy/activate.sh "$first" </dev/null
expect_failure bash deploy/rollback.sh <<<y
bash deploy/update.sh <<<y
check "$first" 1

echo change > "$origin/game"
second=$(commit update)
touch untracked
expect_failure bash deploy/update.sh <<<y
rm untracked
git checkout -qb other
expect_failure bash deploy/update.sh <<<y
git checkout -q master
check "$first" 1
bash deploy/update.sh <<<n
check "$first" 1
[[ -d $work/server/releases/$second ]]
bash deploy/update.sh <<<yes
check "$second" 2 "$first"

touch "$origin/fail-tests"
commit broken >/dev/null
expect_failure bash deploy/update.sh <<<y
check "$second" 2 "$first"
rm "$origin/fail-tests"
third=$(commit fixed)
bash deploy/update.sh </dev/null
check "$second" 2 "$first"
touch "$work/server/releases/$third/unhealthy"
expect_failure bash deploy/update.sh <<<y
check "$second" 4 "$first"

# Offline rollback ignores the newer staged release, even after a failed start.
git remote remove origin
expect_failure bash deploy/update.sh <<<y
bash deploy/rollback.sh <<<""
bash deploy/rollback.sh <<<maybe
check "$second" 4 "$first"
bash deploy/rollback.sh <<<Y
check "$first" 5 "$second"
expect_failure bash deploy/activate.sh "$third" "$second" <<<y
check "$first" 5 "$second"
bash deploy/rollback.sh <<<YES
check "$second" 6 "$first"

# Once enabled, check target support, schema and backup before switching.
touch "$work/accounts.conf"
expect_failure bash deploy/rollback.sh <<<y
mkdir -p "$work/server/releases/$first/dist/tools/accounts"
touch "$work/server/releases/$first/dist/tools/accounts/maintenance.js"
touch "$work/incompatible"
expect_failure bash deploy/rollback.sh <<<y
rm "$work/incompatible"
touch "$work/backup-failure"
expect_failure bash deploy/rollback.sh <<<y
rm "$work/backup-failure"
check "$second" 6 "$first"
export test_access=accounts
expect_failure bash deploy/rollback.sh <<<y
touch "$work/server/releases/$first/dist/server/production.js"
mv "$work/accounts.conf" "$work/disabled"
expect_failure bash deploy/rollback.sh <<<y
mv "$work/disabled" "$work/accounts.conf"
bash deploy/rollback.sh <<<y
[[ -e $work/backed-up ]]
check "$first" 7 "$second"
echo "Release tests passed."
