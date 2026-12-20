# Crownfront

A small browser strategy game in which you deploy an autonomous army and command just its king. Crownfront is a working title.

## Run locally

Install Node.js 24 or newer. From the root of a fresh checkout, run these commands in PowerShell.

```powershell
npm.cmd ci
npm.cmd start
```

Open [Crownfront on localhost](http://127.0.0.1:4317). Stop the server with Ctrl+C. If the port is taken, set `$env:PORT = 4318` before starting and open that port instead. On systems without Windows command shims, use `npm` in place of `npm.cmd`.

If you still have the earlier build open, reload once after restarting. Each load starts a new practice war.

## Play your first battle

1. **Deploy.** You lead Gold on the left. Try the suggested formation first. To change it, select a gold piece, then a destination on your half. Select a new follower to change its role. Bring one king and four followers, with at most one healer.
2. **Command.** Choose **Begin battle**. Tap a marked square to step or an adjacent enemy to strike. Tap anywhere on your king’s square to **Hold**. On small boards a pause symbol marks that square. You can also navigate with arrow keys and select with Enter. Red is a practice opponent.
3. **Watch and listen.** Both kings commit their orders together. Each piece then gets 0.4 seconds and a short sound cue. Use the speaker below the board to mute or restore effects. Gold opens the first turn. The lead alternates. The turn report shows what just happened. Discover the pieces through play. The **Field guide** contains stories from the kingdom.
4. **Experiment.** In untimed play, **Replay turn** shows the same sequence at half speed. **Skip playback** goes straight to the outcome. **Rewind turn** takes you back one turn so you can try another choice, even after defeat. You can undo up to 100 turns within the current battle.
5. **Try the clock.** Enable **Five-second turns** before deployment. Five lights along the top of the board count down toward Gold. The last light turns red. Your latest valid order stands when the lights go out. Without an order, your king holds. The next five seconds start when playback finishes or you skip it. Rewind switches that battle to untimed play.

During those five seconds, press an arrow key to queue an order immediately. Press two arrows together for a diagonal, or use the number pad with Num Lock on or off. Each order starts from your king’s current square. You can change it until time runs out.

| 7 ↖ | 8 ↑ | 9 ↗ |
|:---:|:---:|:---:|
| **4 ←** | **5 Hold** | **6 →** |
| **1 ↙** | **2 ↓** | **3 ↘** |

## The war between the seas

The death of a king ends the war immediately. A king left alone can still fight. To save yours, move back to column A. On a subsequent turn, click the **←** just outside the board beside your king to withdraw to reserve. In timed play, **Left** or **4** from column A queues withdrawal immediately. In untimed play, press Left from the king’s square, then Enter. A successful withdrawal ends the battle on the spot. Red retreats through column J.

The victor gains ground based on its furthest surviving piece, with a minimum of one square. Watch the field slide. Pieces cut off beyond the edge go to the winner’s reserve or die if they belong to the defeated side. Survivors marked **◆** keep their ground and their wounds. Returning reserves marked **R** recover and can be placed again. For now, vacant slots get new recruits at no cost.

The coast is 16 squares from the original front in either direction. You can still fight back when you reach it. The withdrawal arrow turns red at the coast. Retreating into the sea loses the war.

**A quick first experiment** — Start untimed. Move B4 to A4 on turn one. Replay that turn, then withdraw. Look at the new line and the reserve. Before deploying again, rewind the withdrawal and try staying on the field.

## Development

The player view omits health, damage values and advance previews of army behaviour. [Developer mode](http://127.0.0.1:4317/?debug=1) starts a separate local session with a table of current and maximum values by square. L, C, F and E are laceration, contusion, fire and electricity.

| Path or command | Purpose |
|---|---|
| `shared/board.ts` | Public pieces, coordinates, events and legal king orders |
| `shared/game.ts` | Server-side resolver, roster, practice opponent, health and moving field |
| `shared/protocol.ts` | Protocol types, action timing and public snapshots |
| `server/` | Local HTTP host, deployment validation, timer, history and developer sessions |
| `client/` | Controls, artwork, action playback and Field Guide |
| `test/` | Engine, replay, deployment, clock and HTTP checks |
| `npm.cmd test` | Compile and run the Node tests |
| `npm.cmd run simulate` | Sample 1,000 repeatable formations with a stationary Gold king. Stop observing each after 100 turns. |
| `npm.cmd run build` | Compile TypeScript into ignored `dist/`. Restart for server changes and reload for client changes. |

## Scope

This is **single-player local practice**. The Node host listens on loopback. There are no accounts, saved campaigns or human matchmaking yet. The server stores wars in memory and checks deadlines on requests. A sleeping tab can miss one order before playback waits for the browser to return. The observation cutoff in the simulation has no effect on live battles.

The artwork, army size, free replacements, opponent and coast distance are provisional.
