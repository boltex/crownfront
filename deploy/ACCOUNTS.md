# Enable Crownfront accounts on the private VPS

This is the second part of the [Ubuntu deployment](README.md). Start from a
working HTTPS playtest with Basic Authentication, a clean master checkout,
Node.js 24.7 or newer in the 24.x line and the standard release links. Keep the
existing playtester credentials. The first account rollout uses both sign-ins.

## First activation

Ask everyone to finish their wars and download replays. The application update
and account activation each ask before restarting. Each restart clears the
in-memory lobby, games and replay archive.

Run as your ordinary SSH user with sudo privileges. Run each command after the
previous one succeeds.

```bash
cd "$HOME/crownfront"
bash deploy/update.sh
bash deploy/enable-accounts.sh
```

1. Confirm the update after the tests pass. This selects a release with account
   support while keeping the old configuration.
2. The [installer](enable-accounts.sh) checks the active revision and stock
   Nginx site. If the site was customized, compare the rendered HTTPS file in
   `dist/deploy/<hostname>/` with the installed site. Review local differences
   before continuing. The installer refuses to overwrite custom settings.
3. Choose a fresh administrator username and enter a unique password twice
   at the hidden prompts. Use 3–20 letters, digits, hyphens or underscores
   for the name and 15–128 characters for the password. Store the password
   safely. The player recovery flow cannot reset an administrator.
4. Confirm account activation. Cancelling here leaves the new database on disk
   and the running game unchanged. Rerun the installer to continue.
5. Wait for the account health check, Nginx reload and timer listing. A failed
   first service activation attempts to restore the old site and service settings.
   The installer prints the location of the saved HTTPS configuration.

The installer creates a dedicated non-login user and the
[systemd override](systemd/accounts.conf). The database lives at
`/var/lib/crownfront/accounts.sqlite`, outside releases and the checkout.
Local test accounts and Basic Auth logins are never imported.
The configured [Nginx map](https://nginx.org/en/docs/http/ngx_http_map_module.html)
forwards just the Crownfront session cookie, strips the Authorization header
and keeps the existing Basic Auth gate on HTTP requests and WebSocket upgrades.
The Node process still binds to loopback and enforces the HTTPS origin and IP limits.

## Verify on the VPS

```bash
sudo systemctl is-active crownfront.service crownfront-backup.timer
sudo systemctl list-timers crownfront-backup.timer --no-pager
sudo journalctl -u crownfront-backup.service -n 10 --no-pager
sudo ls -lh /var/lib/crownfront-backups/
```

Both units should report `active`. The backup is a oneshot service and normally
shows as inactive between runs. Look for a verified snapshot in the journal.

- Open the public site in a fresh private browser. The Nginx prompt should
  precede the Crownfront sign-in screen. Use the new administrator account.
- Select **Account administration → Invitations** and issue one invitation.
  Test it in a separate browser profile or on another computer. That player
  still needs their own Nginx login. A room password is a separate choice.
- Play a turn, refresh to recover a seat and download a finished replay. Verify
  that signing out one player disconnects only that session.
- In a quiet window, sign in with **Remember me** and run
  `sudo systemctl restart crownfront.service`. Refresh and verify that the
  same account remains signed in. Run a backup and recovery rehearsal below.
- Keep Basic Authentication until you have verified backups, account access,
  rate limits and recovery. Then follow [the playtest switch](#switch-playtest-access).

## Switch playtest access

The two commands below control the extra Nginx password prompt. Crownfront
accounts remain mandatory in both states. Opening exposes the login page,
static files and account entry points to the internet. Players still need
an invitation to register. Room passwords are independent.

First deploy the release with these commands using [update.sh](update.sh).
That update restarts the game after confirmation. Finish wars and download
replays before confirming. Check that both sign-ins work and keep a working
Nginx login for emergencies.

From the operator's clean checkout at the active revision, run

```bash
cd "$HOME/crownfront"
bash deploy/open-playtest.sh
```

Review the hostname. Only `y` or `yes` confirms. The script checks the
stock HTTPS site, account override, private prompt, service and timer,
registration policy and anonymous Practice denial. It then takes a verified
backup and sets `CROWNFRONT_ACCESS=accounts` in `/etc/crownfront/online.env`.
This persists even if the switch fails or the site is closed again. Future
starts require `--online --accounts`, even if the service override disappears.
The release scripts will reject a rollback to any earlier build without
`dist/server/production.js`. Keep this first compatible release available.

The script changes only the `auth_basic` directive in the HTTPS site,
tests the configuration, reloads Nginx and checks the public sign-in page,
session endpoint and anonymous Practice denial over HTTPS via loopback.
A failed switch attempts to restore the private site and verify the prompt.
If recovery cannot be verified, check Nginx immediately and run the close command.

Use a fresh private browser from another network to verify the Crownfront
login appears directly. Sign in, enter the lobby and play a turn. To restore
the extra password prompt, run

```bash
cd "$HOME/crownfront"
bash deploy/close-playtest.sh
```

Closing works even when the game is down. Check for the Nginx challenge in a
fresh browser profile. Both commands preserve the password file and database,
refuse customized HTTPS sites and leave the game process running. Existing
WebSocket connections can survive an [Nginx reload](https://nginx.org/en/docs/control.html#reconfiguration).
To disconnect a player immediately, revoke their sessions or suspend them in
Account administration. Closing the site does not sign everyone out.

## Backups and recovery rehearsal

The [timer](systemd/crownfront-backup.timer) runs daily at 04:15 UTC with
up to 15 minutes of jitter and catches up on missed runs. The [backup
service](systemd/crownfront-backup.service) verifies each SQLite snapshot before
publishing it. It keeps 14 UTC dates. Extra runs replace that day's snapshot.
The live service cannot access the backup directory. Store an encrypted copy
off the VPS as well. Local snapshots alone cannot survive losing the server.

Use a disposable recovery copy to test restoring without replacing the live
database. This example uses the latest daily backup.

```bash
sudo systemctl start crownfront-backup.service
cd /opt/crownfront/current
latest=$(sudo find /var/lib/crownfront-backups -maxdepth 1 -type f -name 'accounts-????-??-??.sqlite' | sort | tail -1)
copy=/var/lib/crownfront-backups/restore-$(date -u +%Y%m%dT%H%M%SZ).sqlite
sudo -u crownfront-game /usr/bin/node dist/tools/accounts/maintenance.js prepare-restore "$latest" "$copy"
sudo -u crownfront-game env CROWNFRONT_DB="$copy" /usr/bin/node dist/tools/accounts/cli.js status
```

The recovery copy must be a new file. It clears all sessions, recovery codes
and pending invitations. It contains sensitive account data and falls outside
daily rotation. Delete the rehearsal copy after verifying its exact path, or
keep it securely for a planned recovery.

For an actual recovery, stop the timer, wait for any backup to finish and stop
the game. Preserve the old database and any journal files together. Check
the snapshot's account statuses and credentials for changes since it was
created, including recent suspensions and password changes. Install the
verified recovery copy at the configured path with owner and group
`crownfront-game` and mode `0600`. Keep the directory at `0700`. Start the
game, verify sign-in and restart the timer. Users must sign in again.

## Schema 4 rehearsal

An existing schema 3 production database needs a separate migration before
the results release can start. The normal updater refuses the mismatched
schema. Do not run the local account CLI against the live database to bypass
this check.

With the **new** build, rehearse on a snapshot in a private directory. Pass
absolute paths. The destination must be a new file.

```bash
node dist/tools/accounts/maintenance.js prepare-upgrade /path/to/v3.sqlite /path/to/new-v4.sqlite
node dist/tools/accounts/maintenance.js check /path/to/new-v4.sqlite
```

The command copies, migrates and verifies the new database, preserving sessions,
invitations and recovery codes. Protect it like the live database. This is a
rehearsal only. Leave the running service on its original file. For a live
cutover, plan downtime and a paired release/database rollback. Take the final
snapshot with writers stopped to avoid losing changes since rehearsal.

## Updates and rollback

Continue using [the normal release scripts](README.md#updates-and-rollback).
With the override installed they refuse a legacy release or an incompatible
schema before switching, and require a successful backup. The first rollback
to a pre-account release will therefore be blocked. Keep this first working
account release for subsequent rollbacks. An application rollback leaves the
database in place. Never switch the release symlink by hand to bypass the check.

Online startup opens an existing compatible database with an active
administrator. It never auto-migrates the live file. For a future schema
change, stop and plan that release's migration and reverse path. Test the
migration on a separate snapshot and retain a pre-migration backup before
changing live data. The local account CLI can apply migrations on open, so
use the matching installed release and the intended database path.

For diagnostics use `sudo nginx -t` and
`sudo journalctl -u crownfront.service -n 50 --no-pager`. Keep passwords,
cookies, reset codes, invitations and database contents private.
