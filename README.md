<p align="center">
  <img src="assets/branding/crownfront-logo.png"
       alt="Crownfront"
       width="600">
</p>

A strategy game in which you deploy your army and command its king to conquer and protect your kingdom.

## Run locally

Install Node.js 24.7 or newer for the built-in Argon2id support used by the account tools and tests. From the root of a fresh checkout, run these commands in PowerShell.

```powershell
npm.cmd ci
npm.cmd start
```

Open [Crownfront on localhost](http://127.0.0.1:4317). Stop the server with Ctrl+C. If the port is taken, set `$env:PORT = 4319` before starting and open that port instead. On systems without Windows command shims, use `npm` in place of `npm.cmd`.

The server loads the client and game rules together at startup. After editing the game, restart with `npm.cmd start` and reload the page to use the new build. Run `npm.cmd ci` first if the dependencies changed. In Practice the deployment clock starts when you press **Start war**.

## Local player accounts

The account tools and browser preview share one local database. Regular Practice,
LAN and Arena remain independent. Use disposable credentials for local testing.
The [VPS account installer](deploy/ACCOUNTS.md) creates a separate production
database and keeps the private playtest's Nginx sign-in in place.

Run these commands one at a time from the checkout. The first administrator can
only be created in an empty database. Replace `Keeper` and `Rowan` with names of
your choice. Each name must contain 3–20 ASCII letters, digits, underscores or
hyphens. Case is preserved for display and ignored for uniqueness.

```powershell
npm.cmd run accounts -- init
npm.cmd run accounts -- bootstrap Keeper
npm.cmd run accounts -- invite Keeper
npm.cmd run accounts -- register Rowan
npm.cmd run accounts -- invitations Keeper
```

Enter passwords and invitation codes at the hidden terminal prompts. Use 15–128
characters for passwords. Copy the invitation code when it appears. Only its
digest is saved. A code expires after seven days and works once. The invitation
list shows the ID, creator, expiry, recipient and status. The administrator
commands require the administrator's account password.

| Command after `npm.cmd run accounts --` | Effect |
|---|---|
| `status` | Show the database path, schema version, registration mode and account count. |
| `revoke Keeper 1` | Revoke pending invitation number 1. |
| `recover Keeper Rowan` | Issue a single-use reset code for active player Rowan after verifying their identity. |
| `players Keeper` | List players, status, active session count and last sign-in. |
| `sign-out Keeper Rowan` | Sign Rowan out on every device. The player can sign back in immediately. |
| `suspend Keeper Rowan` | Block sign-in and invalidate all of Rowan's sessions and recovery codes. |
| `restore Keeper Rowan` | Allow a suspended player to sign in again. Old sessions and recovery codes stay invalid. |
| `backup data/snapshot.sqlite` | Save a consistent snapshot to a new file without upgrading the source. |
| `--help` | Show all available commands. |

The default file is `data/crownfront.sqlite`. Set `CROWNFRONT_DB` to use a
different local file. Keep databases and backups private. Opening a database
applies pending migrations in a transaction. A newer schema is rejected.
To test a restore, point `CROWNFRONT_DB` at a **copy** of a snapshot and run
`status`. Clear the variable to return to the default file.

### Multiplayer results and Elo

Run `npm.cmd run ratings:demo` for five scripted wars with two disposable
accounts. It uses an in-memory SQLite database, regardless of `CROWNFRONT_DB`.
The table shows both ratings and when the players finish provisional play.

Choose **Ranked war** from setup or the multiplayer lobby while signed in.
The server pairs the first two available accounts, assigns Gold and Red at
random and starts deployment immediately. Elo doesn't affect pairing. **Cancel
search** or close the tab to leave the queue before pairing. If pairing wins
the race with cancellation, the war starts and the cancellation is ignored.
An account can have one search or one multiplayer seat across all devices.
Waiting players stay private. Once a war starts, others can watch from the lobby.

To try it locally, run `npm.cmd run auth` with two registered accounts. Sign
in using separate browser profiles. Select **Ranked war** in each. Try
refreshing during deployment, then concede in one window. Both players
see the Elo changes. Choose **Return to lobby** and search again for another
ranked war. There are no direct ranked rematches.

Rooms opened through **Create war** are **casual**, including rematches and
rooms using the default rules. On a server with accounts, completed casual
wars contribute internal balance data only. The summary stores settings,
balance version, dates, outcome, rounds, turns, final front and per-side
totals for recruitment, coin spending, royal deaths and revivals, possessions,
theft, looting and advances. It omits account IDs, room and player names,
private orders and replay contents. Practice, LAN, Arena and imported
replays contribute no results. Replay downloads continue to use the temporary
in-memory archive.

Ranked wars require two distinct active accounts and the server's fixed rules. Each
player starts at 1200 Elo with K = 32. The first five ranked wars count
toward the rating. Players leave provisional status when the fifth ends.

Only the final decision counts. A territorial stalemate awards a win, an even
front at stalemate or two fallen Kings gives a draw. Concessions count, as do
victories claimed after the reconnect window expires. A disconnect alone
doesn't award a win. Unfinished wars and wars with both players absent at
the decision are excluded. Each ranked war stores both players' ratings before
and after, updates their records and tracks their peak ratings in one transaction.

Ranked play uses the [default settings](shared/settings.ts) unless the server
administrator sets `CROWNFRONT_RANKED_SETTINGS` to a complete JSON object
before startup. For example, to try eight-second King orders locally, run

```powershell
$env:CROWNFRONT_RANKED_SETTINGS = '{"width":10,"height":7,"coast":5,"obstacles":2,"startingCoins":{"gold":12,"red":12},"income":{"gold":0,"red":0},"deploySeconds":45,"orderSeconds":8,"actionMs":400}'
npm.cmd run auth
```

Stop the server and run `Remove-Item Env:CROWNFRONT_RANKED_SETTINGS` to restore
the defaults. The server rejects invalid settings, unequal budgets or incomes,
odd obstacle counts and unlimited clocks. The form controls still apply to
Practice and casual rooms. On a VPS use a separate systemd environment
override for custom rules. The playtest scripts expect a stock `online.env`.

The local account tools upgrade to **schema 4**. Back up existing databases
before first use. For a deployed server, read the
[offline migration notes](deploy/ACCOUNTS.md#schema-4-rehearsal) before updating.

### Leaderboard and player profiles

Sign in and choose **Leaderboard** beside **Ranked war**. Select a name to
open a player's profile. **My profile** stays at the top of every page.
You can also open **My ranked profile** from your account menu.

Only completed, scored ranked wars count. Active players appear after one
such war, in a provisional section until their fifth. The leaderboard then
orders them by Elo. Tied players share a rank and appear alphabetically.
For example, two players tied for first are followed by third place.
Suspended accounts are hidden until restored. Use **Refresh** for the latest
standings. Practice and casual play never change these records.

Profiles show current and peak Elo, rank, wins, losses, draws, win rate
(wins divided by all ranked wars), longest war in turns and largest single
advance in columns. Only you can see your favourite unit, Kings revived,
coins stolen and Ghost possessions. Favourite means most individual units
recruited across ranked wars, with alphabetical ties. A pair of Wolves
counts as two. These numbers come from the saved summaries, independently
of the temporary replay archive.

### Registration

`CROWNFRONT_REGISTRATION` controls local player registration. The default
`invite` requires a code, `closed` blocks registrations and `open` allows
registration without a code after the administrator is created.

### Local authentication preview

Run `npm.cmd run auth` and open [Crownfront](http://127.0.0.1:4317) using the
exact address printed on startup. Sign in with an existing account or use
**Create account** with a fresh invitation from the administrator. Open
registration omits the code field. Closed registration hides the link.

- **Remember me** keeps this browser signed in across restarts. Leave it off
  on shared computers and sign out when finished.
- Select your name or the profile icon in the top bar to change your password,
  review active sessions and sign out one or all browsers. To test revocation,
  sign in with a second browser profile. Tabs in one profile share a cookie.
- **Forgot password?** accepts a one-time recovery code issued by an administrator
  from the account menu or with `npm.cmd run accounts -- recover Keeper Rowan`.

In the preview the server requires a valid session for Practice, the multiplayer
lobby, rooms, spectating and replay downloads. It supplies the player's display
name from the account. The normal local, LAN and online commands leave the
account interface and API disabled. The VPS service opts in with `--online --accounts`.

#### Account administration

Sign in as the administrator, select your name in the top bar and choose
**Account administration**. Each change requires your administrator password.
Select **Refresh** to see recent sign-ins and changes from other windows.

- In **Players**, search by username and expand a player to see their last
  sign-in and current sessions. Sign out one browser or all devices. Suspending
  a player also blocks new sign-ins and cancels pending recovery codes.
  **Restore access** allows a fresh sign-in. These actions apply only to players.
- To help a player who forgot their password, verify their identity privately,
  then choose **Recovery code**. Share the code privately within 15 minutes.
- In **Invitations**, create a single-use invitation, check who used one,
  or revoke a pending invitation. Copy each new code before leaving the dialog.
  The list cannot retrieve a previously issued code.

Browser changes close affected room and lobby sockets immediately. Changes
made with the CLI are detected on the next action, update or five-second
session check. Normal disconnect rules apply. The war clock continues and the
seat stays reserved for 60 seconds. Suspension does not award an instant victory.

#### Try account multiplayer

1. Sign in with two different accounts in separate browser profiles. A regular
   window and a private window also work. Two regular tabs share one account.
2. Create a war as one player and join as the other. Each account can hold one
   multiplayer seat across all rooms and devices. Practice and spectating remain
   available. Room passwords still apply to guests and spectators.
3. Close a player's tab during deployment. Within 60 seconds, open **Multiplayer**
   as that player and choose **Rejoin war**. The private army and clock are still
   on the server. Another browser cannot take over a connected seat. Refreshing
   the original tab also checks that its reconnect ticket belongs to the account.
4. Try signing out or revoking a session. Its sockets close and the ordinary
   reconnect period starts. Leaving the room explicitly still concedes a live war.

Practice games and their downloads belong to their creator. Multiplayer downloads
require the replay key and an account that played in or was admitted to watch
that war. A rematch starts a fresh list of participants. Account IDs, session
IDs and credentials stay out of the exported file. Rooms and replay archives
remain in memory and disappear on restart.

The preview uses the CLI database and registration settings. Back up any existing
test data before upgrading. Older releases cannot open the new schema. Use
`npm.cmd run build` followed by `node --test dist/test/auth.test.js` to exercise
sign-in, game access, seat ownership and replay permissions with temporary databases.

All paths below start with `/api/auth/`. Send POSTs from the exact local origin
printed on startup with `Content-Type: application/json`, `X-Crownfront: 1` and a
JSON object. Send an empty object when no arguments are needed. Keep passwords,
codes and session secrets out of URLs, command arguments and browser storage.

| Request | Body fields and behaviour |
|---|---|
| GET `session` | Current session or null, plus registration mode |
| POST `register` | `username`, `password`, and `code` in invite mode. Sign in separately. |
| POST `login` | `username`, `password`, optional boolean `remember`. Rotates this browser's cookie. |
| GET `sessions` | Active sessions for the signed-in account, with a flag for the current device |
| GET `admin` | Player directory, session summaries and invitation history for an active administrator |
| POST `admin` | Administrator password and an action from the [administration types](shared/admin.ts) |
| POST `revoke` | `id` from the device list. Other accounts' sessions cannot be revoked. |
| POST `logout` or `logout-all` | Sign out this device or all devices |
| POST `change-password` | `password` and `newPassword` while signed in |
| POST `reset-password` | Administrator-issued `code` and `newPassword` |

Sign-in sets a host-only, Secure, HttpOnly, SameSite=Strict cookie. Only a hash
of its random secret is saved in SQLite. Device IDs cannot authenticate requests.
Regular sessions use a browser-session cookie and expire after an idle hour or
12 hours total. Remembered sessions expire after seven idle days or 30 days total.
Activity is recorded at most once per minute. Visible tabs check for revocation
on focus and every minute. Idle checks send `X-Crownfront-Passive: 1` so they
do not extend the session. Signed-in forms and game requests send the current
session ID in `X-Crownfront-Session` to detect a changed cookie in another tab.
Both administrator routes require that header.
Room sockets check the cookie on upgrade and compare the first message's
session ID with that connection. Incoming actions and outgoing updates recheck
the session. Idle connections are checked every five seconds.
The preview permits two simultaneous
password operations and throttles bursts globally and per sign-in name.

Give a recovery code privately to the verified player. It expires after 15 minutes
and a new code replaces the previous one. This flow cannot reset an administrator.
Changing or resetting a password invalidates all sessions and outstanding recovery
codes for that account. The player signs in again with the new password.

## Play on two computers over a LAN

On a trusted home network, run this on **one computer** after installing the dependencies. Other players and spectators only need a browser.

```powershell
npm.cmd run lan
```

1. Open the **same address printed in the terminal** on both computers. The LAN server uses port 4318 by default. A separate localhost server has its own lobby.
2. Choose **Multiplayer** and **Create war** on the host. Keep **Player** selected and open a room.
3. On the other computer, choose **Multiplayer** and select the war, or open the **Room link** from the host’s waiting room. The link selects the room without sharing the password or claiming a seat. Join or watch, then follow the ready and start steps below.

The server listens on one private IPv4 address and accepts connections from that subnet. If several addresses match, pick the host’s Wi-Fi or Ethernet address with `npm.cmd run lan -- --address <IPv4>`. If the page only loads on the host, check that the computers can reach one another and that the host firewall allows incoming TCP connections on the chosen port. Guest Wi-Fi may isolate devices.

The lobby is visible to others on that subnet. HTTP and WebSocket traffic is unencrypted, so use a disposable room password and keep the server off the public internet. Stop sharing with Ctrl+C. Stopping the server ends its wars.

## Online mode behind a local HTTPS proxy

For a private Ubuntu 24.04 playtest, follow the [deployment guide](deploy/README.md). It covers the Nginx sign-in, HTTPS and WebSockets, the systemd service, tested releases and rollback. Preview the configuration locally with `node deploy/render.mjs play.example.org`.

After the first deployment, use `bash deploy/update.sh` or `bash deploy/rollback.sh` in the server checkout. Both [release commands](deploy/README.md#updates-and-rollback) ask before restarting the game. Save replays before confirming.
To add player accounts to an existing private server, follow the [account rollout and recovery guide](deploy/ACCOUNTS.md).
Once verified, [open or close the playtest](deploy/ACCOUNTS.md#switch-playtest-access)
to toggle the extra Nginx password prompt without restarting the game.
Production requires `--online --accounts` by default. The private bootstrap
setting is reserved for initial deployment behind Nginx authentication.

For development and private playtesting. The existing localhost and LAN commands work independently of this mode. To start the upstream process in PowerShell, supply your proxy's public HTTPS origin.

```powershell
$env:CROWNFRONT_ORIGIN = "https://play.example.org"
$env:CROWNFRONT_MAX_SPECTATORS = "8"
npm.cmd run online
```

Replace the example origin with the exact browser origin, including any nonstandard port. The spectator setting is optional. Zero closes spectator admission. Online mode rejects missing or invalid origins, LAN selection and custom AI presets. It disables developer mode. The process binds to `127.0.0.1` on `PORT` (default 4317). Direct browser requests to that port are refused. Run `npm.cmd test` to exercise the proxy boundary locally without DNS or certificates.

The proxy must run on the same trusted host and serve the whole site under one HTTPS origin. It must validate the public host, forward the matching `Host` and original browser `Origin`, **overwrite** `X-Forwarded-Proto` with `https` and **overwrite** `X-Real-IP` with the connecting client's single IP. Crownfront ignores `X-Forwarded-For`. Forward WebSocket upgrades at `/api/room` and allow idle connections beyond the 20-second ping interval. Keep the upstream port private. Avoid logging Practice session URLs or credential headers.

The lobby is visible to everyone admitted by the proxy. Apply access control there for a closed alpha, including the WebSocket and API routes. Room passwords control individual rooms. This command does not provision certificates, configure a proxy or publish a site.

| Initial online limits | Per server | Per client IP |
|---|---:|---:|
| WebSockets including lobbies and spectators | 96 | 12 |
| Hosted rooms | 12 | 3 |
| Practice sessions | 16 | 4 |
| Concurrent room password operations | 4 | |
| Concurrent replay compressions | 2 | |

These are protective limits for a single process, pending load tests. Users sharing an internet connection share the IP limits. New Practice wars can replace the same tab's previous session. Idle Practice sessions expire after 30 minutes. Missing a WebSocket pong triggers the usual disconnection rules. The server limits request bursts, upgrades, messages, room creation, password guesses, Practice starts and replay downloads independently. See [online.ts](server/online.ts) for the settings.

## Play in two windows

1. Open [Crownfront](http://127.0.0.1:4317) in two windows on the same computer. Choose **Multiplayer** and set a display name in each window.
2. In the first window, click **Create war**. Keep **Player** selected, choose your side and settings, then press **Create room**. Give the war a name, optionally set a password and click **Open room**. Try **Unlimited** for both clocks if controlling both sides yourself. Easy and Hard start private practice instead.
3. In the second window, select the war in the live list or filter by its six-character code. Check the rules, enter any required password and join the open side.
4. The guest presses **Ready** and the host presses **Start war**. Changing settings clears the guest’s readiness. The deployment clock starts only when the host starts the war.
5. Each player recruits and places privately. Press **Lock deployment** when ready. Both armies appear when both sides lock or time expires. Choose a King order and press **Enter**, tap the same square again or use **Confirm**. A confirmed order is final for that turn.

**Watch a war.** In another window, select the room and click **Watch**. The same password applies. Spectators can join before or during play, even with both seats full. They see fixed survivors during deployment, then the revealed formation, clocks and actions. They cannot see draft orders, private purchases or developer stats.

**Skip playback** shows the outcome locally. Both players get their next order window at the same time. The server runs the clock even with a tab in the background. Pause, step, rewind, quick rematches and developer stats are available in Practice only.

**Casual rematch.** Both players can vote for a fresh war with the same settings and sides exchanged. Spectators stay in the room. Either player can return to the lobby instead.

**Leaving and reconnecting.** Refresh the same tab within 60 seconds to reclaim your seat. Timed play continues. After that interval, the remaining player can claim victory. Leaving explicitly during play concedes the war. Before play starts, a departing guest frees the seat and a departing host closes the room. Restarting the server clears all rooms.

## Full-war recordings

The server records Practice and multiplayer wars automatically. On the final results screen, click **Download replay** before leaving or starting a rematch. Both players and admitted spectators can download the finished war. Anyone with the resulting `.cfr` file can read or share it, including the player display names.

On **New war**, select **Import replay** below the opponent choices. Pick a `.cfr` file to see the players, field size and counts of battles, turns and events. Expand **Battle results** to reveal the winner and advances. **Replay summary** reopens the last successful import in this tab until you reload the page. Use **Choose another file** to switch recordings. The browser checks the file locally without uploading it or changing your war settings.

Choose **Watch replay** in the import summary or on the final results screen. The viewer uses the recorded board and actions, so it can play a finished war without running the AI or current combat rules. Playback starts at the first revealed formation and skips private deployment and thinking time. **Replay turn** in Practice still plays just the last turn.

| Control | Effect |
| --- | --- |
| Play button or Space | Pause or continue. Play again restarts a finished replay. |
| Left / Right | Step back or forward one action. |
| Shift + Left / Right | Jump to the previous or next turn. |
| Battle selector and arrows | Jump to the opening of a battle. |
| Timeline | Drag to review a position. Diamonds mark new battles. |
| Home / End | Jump to the first formation or final result. |
| Speed | Choose ¼×, ½×, 1×, 2×, 4× or 8× the recorded pace. |
| Exit replay or Escape | Return to the import summary or the finished game. |

Seeking pauses playback. Opening the Field guide or switching tabs also pauses it. A replay opened from a multiplayer result is local to that browser. Other players can keep watching independently. A new live war takes priority when a rematch starts.

Each recording includes the war name, public player names or Practice labels, sides, AI difficulty where applicable, settings, dates and result. Each turn starts with the spectator board and records the actions in resolution order. The server also saves the board after a front shift and at the end of the war, including any terrain that scrolls back into view.

Rewinding in Practice removes the abandoned turns and any superseded ending. A rematch creates a separate recording with the new sides. Forfeiting during deployment keeps unrevealed placements private. The recorder excludes draft orders, credentials and hidden stats, even in developer mode.

The server keeps up to 64 completed wars in memory across room closures and rematches. Online mode also limits the completed archive to 64 MiB of JSON, evicting the oldest first, and each recording to 16 MiB. An oversized war continues without a downloadable recording. A restart clears the archive. Downloaded files remain on your device. The file format is gzip-compressed JSON, limited to 8 MiB compressed and 32 MiB expanded. Import checks the format version, settings, board and event structure, and turn sequence. These checks do not authenticate the author or verify the outcome.

For server-side tests, `createApp().replays` exposes an archive with `ids` in completion order and `get(id)` for a detached copy. A standalone `Practice` or `Match` exposes its completed recording through `.replay`. Only the finished game view carries the download key. It is separate from the public file ID, room code and seat credentials. The archive has no public listing.

## Set up a war

Choose **Gold** (default) or **Red** above the field preview. Gold always starts on the left and Red on the right. The board and controls keep the same orientation. Gold acts first on turn one.

Choose **Easy** or **Hard** to practise against the computer, or **Player** to host a room. All use the same rules and the budgets you set. Change the field to preview its size, starting pillars and distance between the seas. The crowns mark the automatic starting squares. You can place your king anywhere in your half during the opening deployment.

| Setting                 | Default    | Choices                                                                         |
| ----------------------- | ---------- | ------------------------------------------------------------------------------- |
| Opponent                | Easy       | Easy or Hard. A command-line preset adds Custom.                                 |
| Field size              | 10 × 7     | Even widths from 6 to 24, heights from 5 to 16                                  |
| Coast distance per side | 5          | 0–64 columns. At zero, the first royal withdrawal ends the war.                 |
| Obstacles               | 2          | 0–20 pillars. Pairs mirror each other, with an odd extra pillar on Gold's side. |
| Starting coins          | 12 each    | 0–100 per side                                                                  |
| Coins per battle        | 0 each     | 0–10 added before each deployment after the first                               |
| Deployment              | 45 seconds | 15, 30, 45, 60 or 90 seconds, or unlimited                                      |
| King commands           | 5 seconds  | 2, 3, 5, 8, 10 or 15 seconds, or unlimited                                      |
| Action duration         | 400 ms     | 100–800 ms in 100 ms steps                                                      |

Both coin settings start linked. Click a chain to change Gold and Red independently. Linking again copies Gold’s amount to Red. Settings apply for the whole war. **New war** returns to setup with the last choices. **Restore defaults** restores Gold and the eight war settings, then selects Easy, or Custom if you started the server with opponent options.

## Play your first battle with the defaults

1. **Recruit.** Your army starts in reserve. Two neutral pillars stand on the field. Your king is free and waits in the reserve below the board. You start with **12 coins** by default. Each purchase costs one coin. Hover over or focus a recruit to read its tale. Buying a wolf gives you two wolves to place independently. You can buy any mix, including several of the same kind. The opposing army pays from its own purse.
2. **Deploy.** You have **45 seconds** before each battle. Choose a reserve icon or buy a follower, then click a free square in the highlighted zone. On the default field, Gold starts in A–E and Red in F–J. The selected icon follows your pointer over valid squares. Buying a pair selects the rightmost wolf first. After each placement, selection moves one icon left, wrapping to the right end of the reserve. You can choose another icon at any time. Click a piece you just placed to pick it up again for free. Survivors (◆) stay fixed. Pillars block placement and ordinary movement.

   **Placement sets activation order.** Both Kings act first. Each army's surviving followers keep their relative order, followed by reinforcements in the order you place them. The numbers on your pieces show that sequence until battle begins. You can place the two Wolves at different points in the sequence.

   **Drag** a movable piece to an open square or onto another movable ally to swap. Both keep their numbers. Drop outside the zone or press Escape to cancel. **Tap or click** to return a piece to reserve. Placing it again sends it to the end of the follower sequence. The King always keeps royal priority.

3. **Begin battle** ends private deployment early. Both sides see each other’s new placements only when battle begins, whether you press the button or time runs out. Fixed survivors stay visible throughout. Any missing king takes the nearest open rear square, starting the search at A4 for Gold or J4 for Red on the default field. Unplaced followers stay in reserve.
4. **Command.** Tap a marked square to step, an adjacent enemy to strike, an ally marked **⇄** to swap places, or your king to select **Hold**. You can change the highlighted choice. Press **Enter** or tap the same square again to confirm.
5. **Watch and listen.** Both kings commit their orders together. Most actions take 0.4 seconds by default and have a short sound cue. A fallen king gets a separate crown animation lasting twice your chosen action time. Use the speaker below the board to mute or restore effects. Gold opens the first turn. The lead alternates. The turn report shows what just happened. Discover the pieces through play. The **Field guide** contains stories from the kingdom.
6. **Experiment.** During playback, **Pause after action** stops at the next action boundary; **Next action** advances one action, and **Resume playback** continues. In untimed play, **Replay turn** shows the same sequence at half speed. **Skip playback** goes straight to the outcome, even while paused. **Rewind turn** takes you back one turn so you can try another choice, even after defeat. You can undo up to 100 turns within the current battle.
7. **Try the clock.** In **New war**, choose a time under **King commands**. Each light along the top of the board represents one second. Your latest valid order stands when the lights go out. Without an order, your king holds. The next countdown starts when playback finishes or you skip it. Rewind switches that battle to untimed play. The next battle uses the original setting.

After a battle, **Quick rematch** starts a fresh war with the same side, settings and difficulty. Easy recruits again and Hard draws another opening, which can repeat by chance.

**Make way for your King!** Only a king can order a swap. Choose an adjacent ally, including diagonally, by tapping or using the usual movement keys. The ally keeps its activation and acts from the king’s old square. If the opposing king strikes that square after the swap, the ally takes the blow. A friendly Catapult or a Ghost inside a pillar cannot make way. The practice king can also swap while retreating.

**Automatic turns.** When your king is asleep, the command clock and move choices disappear. A hit wakes a sleeper immediately. If your king misses a command, you get a chance to give another order before the king can fall asleep again. Use **Pause automatic turns** or **Play next turn** to inspect the action. Rewinding to an automatic turn leaves it paused.

**Possession.** A Ghost makes an adjacent enemy take one immediate bonus action for the Ghost’s army. The Ghost then emerges and the host keeps its normal turn. A possessed king’s token changes sides during the bonus action while the crown keeps its original colour. You still choose your next order.

**Easy.** The computer spends a random amount from one coin up to its remaining budget when it can recruit. It picks random followers and deploys them and returning reserves on open squares. Its king starts at the centre of its rear column (A4 for Gold or J4 for Red by default) or the closest available square. It strikes an adjacent enemy, including diagonally, favouring your king. It tries to retreat when badly wounded or when your fighters close in with a clear numerical advantage. If the way home is blocked, it fights back. It looks for a safer square when a boulder is incoming. With no threat or target, it holds.

**Hard.** The computer draws one of the eight original opening formations, then uses the Smart King and Smart reinforcements. The King considers possible replies to each order and plays out the entire turn before choosing. It can swap allies into combat, seek a way home and fight on at the coast. It never chooses to jump into the sea. To try this opponent in Arena, use `--red smart --red-opening mix`.

**Custom.** Launching the server with `--smart`, `--opening` or `--reinforcements` adds a preselected Custom option alongside Easy and Hard. For example, `npm.cmd start -- --smart` pairs the Smart King with random opening recruitment. Add `--opening mix` to draw a hand-designed opening for each new war or rematch, or use `--opening battery` to face the same opening repeatedly. Choosing Easy or Hard uses that level's usual behaviour for the new war.

**Reinforcements.** From battle two, Smart places returning veterans first, saves more coins when ahead and spends as much as fits at the sea. It responds to visible survivors, exposed bones and incoming boulders. It compares three purchase plans by simulating two turns with both Kings holding. It assumes a missing enemy King returns near home and cannot see the opponent’s new placements, reserves or purse. Use `--smart --reinforcements random` for the Smart King with Easy recruitment, or `--reinforcements smart` for the reverse.

During deployment, use arrows to navigate and Enter to select a square. In battle, every order starts from your king. Hold one arrow and press another for a diagonal, or use the number pad with Num Lock on or off. **Space** or **5** selects Hold. Pressing **Enter** with no selection confirms Hold.

- **Unlimited turns** wait for confirmation. Take as long as you like to revise your choice.
- **Timed turns** resolve immediately when you confirm. Otherwise the last valid choice takes effect at the deadline, with Hold as the default.

|   7 ↖   |    8 ↑     |   9 ↗   |
| :-----: | :--------: | :-----: |
| **4 ←** | **5 Hold** | **6 →** |
| **1 ↙** |  **2 ↓**   | **3 ↘** |

## The war between the seas

When a king falls, the remaining pieces finish the turn. A Priest who can revive the fallen king gives him priority over other bodies on adjacent squares, including diagonals. The king’s square must be unoccupied. If both kings are alive at the end of the turn, the battle continues. A lone surviving king wins the war. If both kings are dead, the war ends in a draw.

**Stalemate.** After 12 consecutive turns without progress on the default field, the side holding more territory wins the war. A draw occurs only if the front is at its original position, including when a comeback has brought it back to even. Larger fields allow two turns beyond the longer dimension, with a minimum of 12.

The meter above the board starts each battle as a grooved oval seal. It turns from brass through amber to red with each consecutive turn without progress. Its glow pulses when you have one turn left to prevent a stalemate, unless you prefer reduced motion. Hover over the meter to check the count.

**The first reset turns the seal into a diamond and unlocks withdrawal for both kings.** Starting with the next command, either king can withdraw from its home edge for the rest of that battle. Later quiet turns keep counting toward a draw while the diamond keeps its shape.

Hits count, including hits absorbed by armour and boulders that land on a piece. So do conversions and using a cadaver to revive a unit, raise a Skeleton, feed a Ghoul or recover a coin. Movement, swaps, healing, spells alone and returning to reserve leave the count running. Even the last action of the turn can prevent a stalemate.

**Capture** wins the war immediately when a possessed king leaves the field through the opposing army’s rear edge. Reaching the last column still leaves a chance to escape.

Once withdrawal is available, move your king to its home edge and select the outward arrow beside it. For Gold, press **Left** or **4** from column A. For Red, press **Right** or **6** from the last column (J on the default field). Confirm with **Enter** or a second tap on the arrow. A successful withdrawal ends the battle on the spot.

The victor gains ground based on its furthest surviving piece, with a minimum of one square. Watch the field slide. Pieces cut off beyond the edge go to the winner’s reserve or die if they belong to the defeated side. Survivors marked **◆** keep their ground and their wounds. Returning reserves marked **R** recover and can be placed again for free. Unspent coins carry over.

**Reinforcements.** Both armies can recruit before every battle. After a victory, the advancing army can place recruits and reserves only in its rearmost column. The retreating army gets one rear column plus one for each column the field actually slides. If Gold advances five columns on the default field, Gold deploys in A and Red can deploy in E–J, right alongside Gold’s leading pieces. If the winning king returns to reserve and its rear column is full, one follower there goes to reserve to make room.

**Homeland levy.** Each column of your own territory lost for the first time adds one coin to your next deployment budget, on top of any configured income. Each side can raise up to five levy coins over a default war. Retaking and losing the same ground again pays nothing.

Faded crossbones mark a square with a body on it. Skeletons, Ghosts, Fairies, Automatons and Catapults leave no body when destroyed. A number counts multiple bodies on the same square. You can walk across or deploy onto that square. The bones stay on the ground beneath passing pieces and move with the land as the front shifts.

**Incoming boulders.** Watch the ground after a Catapult fires. If a king withdraws before the boulder lands, its shadow moves with the terrain and stays visible during deployment. You can still place pieces there.

**Last stand.** By default each coast is five columns from the original front. A full advance in the opening battle can take you straight to the coast. With the sea at your back, retreating followers run along the shoreline and hold only when both directions are blocked. They can resume fighting if healed. At zero coast distance, both armies face this restriction from the start.

Only the King can choose to enter the sea. The red arrow at the coast is available from the first command, even before the diamond resets. Entering the sea surrenders the war.

**A quick first experiment** — Buy two Knights. Place one on E4 and leave the other in reserve. Begin battle with your king still in reserve to have it appear at A4. Hold until the first hit and watch for the withdrawal arrow. If you withdraw, choose **Deploy next battle** to see which pieces held their ground, how many columns opened up and how much the levy added to your purse.

## Development

The player view omits health, damage values and advance previews of army behaviour. [Developer mode](http://127.0.0.1:4317/?debug=1) starts a separate local session showing current and maximum health and any remaining armour by square. L, C, F and E are laceration, contusion, fire and electricity.

| Path or command        | Purpose                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `shared/settings.ts`   | Rules selected at war creation, validation and opening terrain                                       |
| `client/setup.ts`      | Pre-game controls and field preview                                                                  |
| `shared/board.ts`      | Public pieces, coordinates, events and legal king orders                                             |
| `shared/rules.ts`      | One decision function per autonomous role and a separate function for king orders                    |
| `shared/traits.ts`     | Creature immunities, equipment and targeting eligibility                                             |
| `shared/tactics.ts`    | Shared target selection, movement and retreat                                                        |
| `shared/game.ts`       | Battle state, initiative, activation order, interruptions and victory checks                         |
| `shared/stats.ts`      | Starting HP, damage per hit, weapon and ability ranges, retreat thresholds and support values         |
| `shared/deployment.ts` | Unit creation, purchases, placement, reserves, front shifts and homeland levies                        |
| `shared/effects.ts`    | Applying decisions to the live board and recording replay events                                     |
| `shared/replay.ts`     | Versioned war recording format, turn snapshots and final results                                       |
| `server/replay.ts`     | Shared war recorder and in-memory archive for completed games                                         |
| `client/read-replay.ts` | Local decompression, size limits and replay validation                                               |
| `client/replay-files.ts` | Replay downloads, file selection and war summaries                                                 |
| `client/timeline.ts`    | Indexing battles, turns and actions and reconstructing a position from its nearest turn start         |
| `client/viewer.ts`      | Local replay controls, playback clock and turn report                                                |
| `server/match.ts`      | In-memory two-player war with private commands, shared deadlines and playback                         |
| `server/rooms.ts`      | Lobby, ranked matchmaking, WebSocket rooms, admission, seat recovery, deadlines and casual rematches   |
| `server/standings.ts`  | Ranked leaderboard, provisional placement, public and personal records                               |
| `client/standings.ts`  | Leaderboard and ranked player profile dialogs                                                        |
| `server/network.ts`    | LAN address selection and subnet checks for HTTP and WebSocket connections                            |
| `server/online.ts`     | HTTPS proxy checks, per-address budgets, connection limits and WebSocket heartbeats                     |
| `client/lobby.ts`      | War list, settings preview, waiting room and spectator controls                                        |
| `client/room.ts`       | Hosting, joining and reconnecting a browser window                                                    |
| `server/player.ts`     | Deployment edits, King order validation and board visibility shared with Practice                     |
| `server/opponent.ts`   | Common opponent interface and private deployment for practice and Arena                             |
| `server/ai.ts`         | Easy opponent's deployment and king orders for either side                                          |
| `server/openings.ts`   | First-battle placement order, formation squares and adaptation to the field                          |
| `server/smart.ts`      | One-turn King search against simultaneous replies                                                    |
| `server/reinforcements.ts` | Spending, recruitment and placement from battle two onward                                      |
| `server/evaluation.ts` | Position scoring shared by the Smart King and reinforcement planner                                  |
| `server/forecast.ts`   | Estimates of enemy condition based on public events                                                   |
| `tools/arena/`         | Complete computer wars, reproducible seeds, traces and summary statistics                            |
| `tools/network/`       | Local online server trials with delayed players, spectators, recovery and resource measurements       |
| `server/database/`     | SQLite connections, versioned schema migrations and consistent backups                              |
| `server/accounts/`     | Player registration, administrator bootstrap, password hashing and invitation redemption             |
| `tools/accounts/`      | Local account and invitation commands                                                                 |
| `shared/protocol.ts`   | Protocol types, action timing and public snapshots                                                   |
| `server/`              | Local HTTP host, deployment validation, timer, history and developer sessions                        |
| `client/lore.ts`       | Stories for the Field Guide and piece selection cards                                                |
| `client/`              | Controls, artwork, action playback and Field Guide                                                   |
| `test/`                | Engine, replay, deployment, clock and HTTP checks                                                    |
| `npm.cmd test`         | Compile and run the Node tests                                                                       |
| `npm.cmd run arena`    | Play 100 complete Easy versus Easy wars with the default game settings                               |
| `npm.cmd run simulate` | Sample 1,000 repeatable formations with a stationary Gold king. Stop observing each after 100 turns. |
| `npm.cmd run build`    | Compile TypeScript into ignored `dist/`. Restart for server changes and reload for client changes.   |

To follow a turn, start at `resolve()` in `shared/game.ts`. It builds the initiative queue once and resolves the Kings, incoming boulders and followers in order unless interrupted. Each activation reads the live board through `shared/rules.ts`. Then `applyDecision()` in `shared/effects.ts` updates the board and records public events for playback. A Ghost or Sorcerer can call back into `activate()` for an immediate bonus without consuming the recipient’s regular slot.

A rule can return `nextState` to replace the piece’s private `roleState` before its next activation, including a Sorcerer’s extra action. See `rules.guard` for an example.

A rule can return a `nextStep` callback for follow-up actions within the same activation. Each callback reads the board after the preceding action resolves. See `rules.berserker` for an example. A transformation keeps the piece’s identity so the turn queue and replay both follow its change of form.

To add a role, register it in `RECRUITS` if it can be bought or directly in `ROLES` if it can only be summoned or transformed. Add its profile in `shared/stats.ts`, then its rule, traits, icon, Field Guide story and tests. A role that uses existing actions needs no new code in the turn loop.

### Two-player match tests

The [match tests](test/match.test.ts) run a two-player war in memory. The [room tests](test/rooms.test.ts) exercise real WebSocket connections and server timers. Run both with `npm.cmd run build` followed by `node --test dist/test/match.test.js dist/test/rooms.test.js`.

Create a `Match` with the war settings. Call `view("gold")` or `view("red")` for a player's snapshot, or `view()` for the public board. Pass the trusted seat separately to `apply(side, command, now)`. Each command includes the current shared `phaseId` and that seat's `sequence`. A successful edit advances only its own counter. Both counters restart at zero on a phase change.

The host drives `advanceTo(now)` with monotonic milliseconds. Both players can lock early. Otherwise the deadline places missing Kings or accepts each player's last selection, defaulting to Hold. The server resolves once and schedules playback using the same event durations as the browser. A two-second result interval follows a battle before the next deployment or the end of the war.

### Network trials

Run the online server and scripted clients together on this computer. The runner starts a separate Node process on a temporary loopback port and stops it after the trial. It needs no running game, DNS, certificates or environment settings. Existing games stay separate.

```powershell
npm.cmd run network
npm.cmd run network -- --help
```

The default trial starts three rooms, one spectator per room and one Hard Practice session. It delays Gold's messages by a simulated 20 ms round trip and Red's by 250 ms. Both armies buy and deploy four followers. Their Kings hold at the coast, then Red surrenders on turn three so the runner can compare the recording against live playback. The server uses its normal five-second order clock and 100 ms actions.

Red disconnects for one second after the server acknowledges its first draft order. The runner checks the restored seat, order, sequence and deadline, or catches up to the current phase if the deadline passed. It checks spectator privacy, compares public boards, downloads every completed war and verifies the events with the replay reader. A failed check exits with an error.

| What to try | Command |
|---|---|
| Baseline without simulated delays, drops or AI | `npm.cmd run network -- --gold-ms 0 --red-ms 0 --drop-ms 0 --practice 0` |
| Reconnect after an accepted surrender passes its deadline | `npm.cmd run network -- --turns 1 --drop-ms 5500` |
| Fill all 96 WebSocket slots while AI and replay downloads compete for CPU | `npm.cmd run network -- --rooms 12 --spectators 6 --followers 12 --turns 4 --practice 4 --downloads 2` |
| Emit JSON for comparison between runs | `npm.cmd run --silent network -- --json` |

**Reading the report.** Draft RTT measures the time from choosing an order to receiving its acknowledgement. The usable window is the time left on the server when an immediate draft arrives. It includes the effect of delivery delays in both directions and any time already lost to a disconnect. Resume time starts when the client tries to reconnect, excluding the deliberate outage. The median is p50. The p95 column shows the 95th percentile. Check the minimum usable window for the worst timing.

**Server load.** Each Hard session plays an order when the first room opens an order window and again during final downloads. Hard openings can vary. With `--downloads`, the server also prepares a longer seeded Arena recording before timing begins and compresses it on demand during each order window. CPU is averaged over the timed trial relative to one core. Peak resident memory covers the server process lifetime, including startup. Event loop delay uses a 10 ms sampling interval.

This exercises real HTTP, WebSockets and game clocks on loopback with simulated proxy headers and separate client addresses. The added delays apply to player messages. Spectators, HTTP transfers and handshakes run at local speed. The utility has no remote target option. It does not model TLS, browser rendering, packet loss or a VPS network. Repeat runs on the intended host before drawing capacity conclusions.

### Crownfront Arena

Run computer opponents against each other from the project root. Arena uses the practice game's rules without starting a server or waiting on clocks and playback. Gold opens the first turn. Both sides default to Easy, each with an independent stream of random choices.

```powershell
npm.cmd run arena
npm.cmd run arena -- --wars 1000 --seed 120
npm.cmd run arena -- --trace --seed 120
npm.cmd --silent run arena -- --wars 20 --json
npm.cmd run arena -- --wars 10 --seed 120 --gold smart --red easy
npm.cmd run arena -- --wars 10 --seed 120 --gold easy --red smart
```

Use the same seeds with the opponents reversed to compare the full policies on identical opening boards. To isolate King decisions, give both sides random reinforcements with `--gold-reinforcements random --red-reinforcements random`. Include the same King, opening and reinforcement options when tracing a seed.

To isolate reinforcement choices, keep both Kings on Easy and switch which camp has Smart reinforcements. The first battle of each seed plays out identically in both runs. Wars ending in that battle tell us nothing about reinforcements.

```powershell
npm.cmd run arena -- --wars 100 --seed 120 --gold-reinforcements smart
npm.cmd run arena -- --wars 100 --seed 120 --red-reinforcements smart
```

Smart weighs the average outcome of likely replies (65%) and the worst outcome (35%). It knows its own army and estimates enemy wounds from up to 100 turns of public events in the current battle. It can misjudge returning survivors, healing and old cadavers. It never sees your queued order. Searching a full turn per pair of orders makes Smart tournaments slower than Easy ones.

Each war gets a consecutive seed, starting at 120 by default. With the same code and settings, rerun any seed using `--trace` to see each battle's deployed armies in activation order, remaining coins, reserves, king orders and front shifts. Orders describe the intended square before either king acts.

The summary counts war victories, draws, causes of defeat, average length, wins after losing the first battle and the longest completed war. A withdrawal starts another deployment unless the king is already at the coast. Arena carries survivors, reserves, income, levies and initiative forward through the regular game engine.

Arena lists unfinished seeds separately and excludes them from percentages and averages. Use `--max-turns N` to change the default observation limit of 1,000 turns **across the whole war**. Only the game rules can declare a draw. Run `npm.cmd run arena -- --help` for the options.

### Comparing openings

Each formation specifies a King square, purchases in activation order and target squares for every follower. Use `wall`, `pack`, `battery`, `arcane`, `restless`, `vanguard`, `treasury` or `disruption`. The `mix` option chooses one per war. Only the first deployment changes. Unspent coins carry over and both armies use their usual reinforcement policy from battle two.

```powershell
npm.cmd run arena -- --openings
npm.cmd run arena -- --trace --gold-opening arcane --red-opening vanguard
npm.cmd run arena -- --red smart --red-opening mix --wars 5
npm.cmd run arena -- --compare-openings --wars 10
```

`--openings` lists purchases and squares from Gold's perspective on the default field. Red rotates the pattern by half a turn. The rear files stay near home and the front files follow midfield. If a square is blocked or falls outside the deployment zone, the piece takes the nearest free square. Buying stops when the next purchase is unaffordable or cannot fit, including both Wolves in a pair.

`--compare-openings` tests every formation against random deployment, using the same seeds for each candidate in each seat. Ten wars per side gives 160 wars across eight openings. Both Kings default to Easy. Use `--gold smart --red smart` to change both. The table compares first-battle wins and whole-war wins among completed wars. Different formations also spend different amounts, so the results reflect both placement and spending. Two fixed formations with the same King policies repeat their opening battle exactly across seeds. Subsequent reinforcements can vary.

### Opening variations

Arena can test four changes to each formation separately. `order` moves a purchase to the first follower slot, `position` exchanges two starting squares, `unit` replaces one recruit and `budget` adds or removes the last purchase. The original eight remain the only choices in `mix`. You can replay an experiment by its ID in Arena or practice.

```powershell
npm.cmd run arena -- --variations all --wars 100 --seed 120 --max-turns 5000
npm.cmd run arena -- --variations vanguard --wars 10
npm.cmd run arena -- --trace --seed 136 --gold-opening vanguard-order
npm.cmd start -- --opening battery-budget
```

1. **Screening.** The original and each variation face all eight original formations, twice in each seat. That gives 32 wars per candidate. The two seeds can change later recruitment even when the first battle repeats. A war win earns one point and a draw earns half. The highest scoring variation with a complete schedule advances. Ties follow the order listed above.
2. **Validation.** The finalist and its original each face random armies in both seats on the next `--wars` seeds (100 by default). With the default starting seed, screening uses 120–135 and validation starts at 136. Better, worse and tied compare outcomes for the same seed and seat. An unfinished war skips that pair and prevents a verdict. Use `--json` to inspect individual fixtures, first battles and comebacks.

**Promising** means the variation outscored its original in both stages. Small gains can come from chance. Check different seeds and King policies before changing the opening book. Both Kings default to Easy. Using Smart on both sides takes considerably longer.

### Tuning combat

Edit `shared/stats.ts` to change starting HP or damage. Both use the same channel order — laceration, contusion, fire, electricity. Damage is per hit on one target. A unit dies when **any** channel reaches zero or below. Check the fixed retreat thresholds when lowering starting HP. The Healer, Priest and Sorcerer automatically retreat below half of any starting pool, even as healing fatigue reduces their maximum HP.

A Healer who stays to heal gives a wounded friendly King priority on any of the eight adjacent squares. Otherwise the Healer seeks the nearest eligible patient. Each awake friendly Healer adjacent to the acting Healer adds 25% of the base heal.

A Shaman always chooses the nearest eligible patient, with no special priority for the King. He regenerates up to 8 HP per wounded pool before acting, even during retreat. His heal has triple base strength and costs him 30 HP in each matching pool where the patient gains HP after fatigue.

Each Squire can prompt one contact strike using the assisted fighter’s damage profile. Two Squires can prompt the same awake fighter twice in a turn if an enemy is still adjacent each time. The fighter keeps its regular activation, and armour never stacks. The Efreet’s flaming sword always carries through to the next square, friend or foe. The Samurai saves its sweep for a full activation.

Run `npm.cmd test` after a change. Combat tests use the configured profiles to check damage and set up lethal hits. Some tests also protect specific outcomes, such as a healthy King surviving one direct boulder. If an outcome changes, review the matchup before changing the test. Restart the practice server to play with the new values.

## Scope

The Node host listens on loopback by default. LAN play is opt-in. Lobby names, settings and player names are visible to anyone admitted to that server. Rooms and the ranked queue live in memory. Account servers persist accounts and war summaries in SQLite. Practice checks deadlines on requests and waits for the browser after playback. Two-player rooms schedule deadlines on the server.

The artwork, recruitment prices, terrain layout, opponent and coast distance are provisional.
