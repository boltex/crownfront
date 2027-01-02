# Crownfront private playtest deployment

**Already running the private game?** Use the [account rollout guide](ACCOUNTS.md)
to enable invite-only accounts behind the existing Nginx login. Once verified,
[switch playtest access](ACCOUNTS.md#switch-playtest-access) to control the extra
prompt. New hosts should first complete steps 1–6 below.

This guide targets a **fresh, dedicated Ubuntu 24.04 LTS x86-64 VPS** with systemd, direct DNS and one Nginx instance. Use Bash as an ordinary operator with sudo and working SSH access. Run one game process. Its lobby, wars and recordings live in memory.

```text
Browser    HTTPS + WSS     Nginx :443     HTTP + WS     Node 127.0.0.1:4317
                              │
                    Playtester sign-in
```

Nginx asks for a playtester login over HTTPS before serving the game, Practice, replay downloads or the lobby. The room password remains a separate choice. Only certificate challenges and redirects are available over HTTP. No credentials belong in Git, an invite link or a command argument.

**Preview locally.** From the repository root, run `node deploy/render.mjs play.example.org`. Review the four generated files in `dist/deploy/play.example.org/`. Running the renderer overwrites generated copies for that hostname. It installs nothing. Use the actual hostname on the VPS.

## 1. Prepare the host

Point a DNS A record at the VPS. Add AAAA only with working public IPv6. This setup assumes that clients connect directly to Nginx. Leave any CDN proxy off. Check DNS from another network before requesting a certificate.

Allow inbound TCP 80 and 443 in the provider firewall and host firewall. Keep the upstream port 4317 closed externally. With [Ubuntu UFW](https://ubuntu.com/server/docs/how-to/security/firewalls/), allow your **actual SSH port** before enabling it. Keep the original session open and verify login in a second session. Confirm console access through the VPS provider before changing firewall rules.

Install updates and prerequisites. Reboot if required before continuing. These commands use Ubuntu's Certbot package and the [NodeSource](https://github.com/nodesource/distributions) Node.js 24 repository, scoped to its own APT key.

```bash
sudo apt-get update
sudo apt-get upgrade
sudo apt-get install nginx certbot apache2-utils ca-certificates curl git
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key -o nodesource.asc &&
  sudo install -m 0644 nodesource.asc /etc/apt/keyrings/nodesource.asc
echo 'deb [signed-by=/etc/apt/keyrings/nodesource.asc] https://deb.nodesource.com/node_24.x nodistro main' |
  sudo tee /etc/apt/sources.list.d/nodesource.list
sudo apt-get update
sudo apt-get install nodejs
/usr/bin/node --version
npm --version
sudo systemctl enable --now nginx
```

Confirm the system Node binary reports v24.7 or later in the 24.x line. The test suite uses built-in Argon2id and temporary SQLite databases. Keep the Nginx sign-in enabled.

If the provider disables IPv6 at the kernel level, remove the two `listen [::]` lines from the generated sites before installing them. The remaining instructions assume a standard Ubuntu Nginx layout. Stop at any failed check.

## 2. Prepare a tested release

Use a dedicated checkout. Replace the example hostname below with the name you control. Review the commit before running the deployment scripts. All later sections use the same shell variables and checkout.

```bash
git clone --branch master https://github.com/boltex/crownfront.git "$HOME/crownfront"
cd "$HOME/crownfront"
git log -1 --oneline
DOMAIN=play.example.org
CFG="dist/deploy/$DOMAIN"
REV=$(git rev-parse HEAD)
node deploy/render.mjs "$DOMAIN"
bash deploy/stage.sh
```

[stage.sh](stage.sh) builds the exact committed tree in a new temporary directory as your operator user. It runs the locked install, TypeScript build and full test suite, reinstalls only runtime dependencies and stages a root-owned release under `/opt/crownfront/releases/<revision>`. The service reads from `/opt/crownfront/current`. Staging leaves a running game untouched. Run one deployment at a time.

## 3. Configure the service

Review `$CFG/online.env`. The default allows eight spectators per room. Use zero to disable spectators. Keep the origin, port 4317 and Nginx upstream consistent. [The unit](systemd/crownfront.service) runs the built server with a systemd-managed [dynamic user](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html) and a read-only application tree. It needs no interactive Node version manager or persistent home directory.

```bash
sudo install -d -m 0700 /etc/crownfront
sudo install -m 0600 "$CFG/online.env" /etc/crownfront/online.env
sudo install -m 0644 "$CFG/crownfront.service" /etc/systemd/system/crownfront.service
sudo systemd-analyze verify /etc/systemd/system/crownfront.service
sudo systemctl daemon-reload
sudo systemctl enable crownfront.service
bash deploy/activate.sh "$REV"
sudo systemctl status crownfront.service --no-pager
sudo ss -ltnp 'sport = :4317'
```

Expect only `127.0.0.1:4317`. A plain request to that port should receive 403. [activate.sh](activate.sh) probes the local upstream with the required proxy headers. It prints the previous path, switches the symlink atomically, restarts the service and checks for the game page. If startup fails, it tries the previous release and exits with an error. On a failed first install, fix the configuration, then use `sudo systemctl restart crownfront.service` and recheck status.

## 4. Obtain HTTPS before enabling the game site

Install the HTTP site first. Its [Certbot webroot](https://eff-certbot.readthedocs.io/en/stable/using.html#webroot) must stay available on TCP 80 for renewals. The Nginx files belong in the standard `http` context through `sites-enabled`. Keep these symlink commands for first installation only.

```bash
sudo install -d -m 0755 /var/www/crownfront-acme/.well-known/acme-challenge
sudo install -m 0644 "$CFG/crownfront-http.conf" /etc/nginx/sites-available/crownfront-http.conf
sudo ln -s /etc/nginx/sites-available/crownfront-http.conf /etc/nginx/sites-enabled/crownfront-http.conf
sudo nginx -t && sudo systemctl reload nginx
curl -I "http://$DOMAIN/"
sudo certbot certonly --webroot -w /var/www/crownfront-acme --cert-name crownfront -d "$DOMAIN"
```

Expect a 308 redirect for the homepage. Certbot prompts for contact details and agreement. Check that it created `/etc/letsencrypt/live/crownfront/fullchain.pem` and `privkey.pem`. Never copy those files into the checkout.

## 5. Admit playtesters

Use [htpasswd](https://httpd.apache.org/docs/2.4/programs/htpasswd.html) to create an individual login for each tester. The following example creates the file only if it is missing. Enter a unique, randomly generated password at the prompt. Share it privately.

```bash
AUTH=/etc/nginx/crownfront.htpasswd
sudo test -e "$AUTH" || sudo install -o root -g www-data -m 0640 /dev/null "$AUTH"
sudo htpasswd -B -C 6 "$AUTH" tester1
sudo chown root:www-data "$AUTH"
sudo chmod 0640 "$AUTH"
sudo install -m 0644 "$CFG/crownfront-https.conf" /etc/nginx/sites-available/crownfront-https.conf
sudo ln -s /etc/nginx/sites-available/crownfront-https.conf /etc/nginx/sites-enabled/crownfront-https.conf
sudo nginx -t && sudo systemctl reload nginx
```

Repeat the password command with a different username to invite another tester, or the same name to rotate their password. Remove a login with `sudo htpasswd -D "$AUTH" tester1`. Existing WebSockets remain open until they disconnect. Browsers may retain the login for the browsing session.

The [HTTPS site](nginx/crownfront-https.conf) applies [Basic authentication](https://nginx.org/en/docs/http/ngx_http_auth_basic_module.html) to the entire origin, removes credentials before proxying and forwards [WebSocket upgrades](https://nginx.org/en/docs/http/websocket.html). It limits request bursts and allows 90 seconds between upstream reads. Keep the 20-second game heartbeat enabled.

## 6. Verify and maintain

```bash
curl -sS -o /dev/null -w '%{http_code}\n' "https://$DOMAIN/"
curl -fsS -u tester1 "https://$DOMAIN/" | grep '<title>Crownfront</title>'
sudo install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
sudo install -m 0755 deploy/reload-nginx.sh /etc/letsencrypt/renewal-hooks/deploy/crownfront
sudo systemctl enable --now certbot.timer
sudo systemctl list-timers certbot.timer
sudo certbot renew --cert-name crownfront --dry-run --run-deploy-hooks
```

Expect 401 first and the page title after entering the password. The renewal hook checks Nginx configuration before reloading it. Nginx reloads leave the game process running.

- In a private browser window, visit the HTTPS hostname. Sign in, start Practice and confirm that developer mode is unavailable.
- On two networks, use separate logins to open a room, join, play a turn and restore one seat after a refresh. Check that `/api/room` switches protocols with status 101. Confirm that a spectator sees only revealed units.
- Finish the war and verify a downloaded replay. Save recordings before maintenance.
- During a quiet period run `node /opt/crownfront/current/dist/tools/network/cli.js --help` and the [network trials](../README.md#network-trials). The isolated trial still competes with the live server for CPU and memory.

## Updates and rollback

Production defaults to mandatory accounts. The generated `CROWNFRONT_ACCESS=private`
setting is only for initial setup behind Nginx Basic Authentication. On an older
private installation that still lacks the accounts override, enable accounts
before updating or set this bootstrap value in `/etc/crownfront/online.env`
while the Nginx prompt protects the whole site. Existing account installations
need no manual change. Never overwrite the installed environment with a fresh
template after opening the playtest.

When the [account service override](systemd/accounts.conf) is installed, both
commands check the target release against the live database and take a verified
backup before switching. Legacy releases without account support are rejected.

**A restart ends active wars, removes waiting rooms and clears undownloaded replays.**
Ask players to save their replays first. Both commands show the current and target
releases and ask before restarting, even if nobody is connected. They do not count
players. Only `y` or `yes` confirms. Enter, any other answer or end of input cancels.

### Update

Use your ordinary SSH account. If the checkout predates these commands, run
`git pull --ff-only origin master` once inside `~/crownfront` to get the scripts.
Pulling alone leaves the running game untouched.

```bash
cd "$HOME/crownfront"
bash deploy/update.sh
```

The script fast-forwards a clean `master` checkout to `origin/master`, shows the
commits since the active release, and flags deployment file changes. Review those
before confirming. The build and tests run while the old release serves players.
If you cancel, rerun the same command later. It reuses a staged build of the
same revision. If that revision is already live, there is no restart.

After confirmation, the activation script checks the new server locally and
attempts to restore the old release if startup fails. Repeat the HTTPS and lobby
checks after a successful switch and have testers refresh their browsers.

### Roll back

```bash
cd "$HOME/crownfront"
bash deploy/rollback.sh
```

The first successful update records the former live release in
`/opt/crownfront/previous`. Keep both `current` and `previous` releases on disk.
Rollback works in a new SSH session without GitHub access or a rebuild. It swaps
the two releases on success, so a second rollback will switch back. The checkout
stays on `master`. To select an older staged release explicitly, use
`bash deploy/activate.sh FULL_COMMIT_HASH`. It also asks before replacing a release.
Neither command changes server configuration or restores lost games.

For configuration changes, back up installed files outside the checkout with their original permissions. Re-render and compare before replacing the affected files. Run `sudo nginx -t` before each Nginx reload and `sudo systemctl daemon-reload` after changing the unit. Restart the game for unit or environment changes. Restore compatible configuration separately when rolling back.

Run `bash deploy/release.test.sh` to rehearse these commands with temporary Git
repositories, simulated builds and a simulated game service. It needs no sudo access.

## Diagnostics

| Symptom | Check |
|---|---|
| Service fails or restarts repeatedly | `sudo journalctl -u crownfront.service -n 60 --no-pager`, the release link, Node version and environment file. After correcting a start limit failure, run `sudo systemctl reset-failed crownfront.service` and restart. |
| HTTPS returns 401 | Check the tester name and `sudo -u www-data test -r /etc/nginx/crownfront.htpasswd`. |
| HTTPS returns 403 or 421 | Compare DNS, both site names, the configured origin and proxy headers. Connect through HTTPS. |
| HTTPS returns 502 | Check service status and the loopback listener on port 4317. |
| Lobby reconnects repeatedly | Check the browser's WebSocket status, cached sign-in, exact origin and upgrade headers. Test a fresh private window. |
| Certificate renewal fails | Check public port 80, both DNS address families, the HTTP challenge directory and `sudo journalctl -u certbot.service`. |

The site logs time, status and duration to `/var/log/nginx/crownfront-access.log`. Its request error log is disabled because Nginx can include Practice session URLs there. Keep credentials, raw request paths and replay keys out of shared diagnostics.
