# Crownfront

A small browser strategy game in which you deploy an autonomous army and command just its king. Crownfront is a working title.

**[Project plan and open decisions](PLAN.md)** · [2008 and 2010 prototype review](docs/prototypes.md) · [Rules](shared/game.ts)

## Run locally

Use Node.js 24 or newer. From PowerShell in `C:\prog\crownfront`, run the following on a fresh checkout.

```powershell
npm.cmd ci
npm.cmd start
```

Open [Crownfront on localhost](http://127.0.0.1:4317). Stop the server with Ctrl+C. If the port is taken, set `$env:PORT = 4318` before starting and open that port instead. On systems without Windows command shims, use `npm` in place of `npm.cmd`.

## Play your first battle

1. You are **Gold**, on the left. Keep the suggested formation or select a gold piece and choose a square on your half to move or swap. Selecting a follower lets you change its role. One king, four followers, at most one healer.
2. Choose **Begin battle**. Tap a marked square to move your king, its own square to hold, or an adjacent enemy to strike. Arrow keys and Enter also work. The other pieces choose from the same starting position. Red uses a simple scripted opponent.
3. Turn on **Show army plans** to see movement, attacks and heals before collisions. The turn report lists the results. **Rewind turn** lets you try another order, including after a defeat, until you deploy the next battle.
4. Once comfortable, enable **Five-second turns** before deployment. The latest valid order received by the server before the deadline counts. Without one you hold. Rewinding switches the current battle to untimed play.

Kill the enemy king to win immediately, or win battles to move the front six squares from the starting line. Losing all knights and archers forces an evacuation. You can also withdraw from column A. The winner earns at least one square, measured by the deepest surviving piece beyond the middle. Both armies reset for the next battle. See **Field guide** in the game for details.

## Two experiments worth trying

Both use the default formation and untimed play. Holding every turn is the control. Red kills your king on turn 11.

**What can one knight change?** Start a new war. Move the knight from D6 to E2 during deployment. Hold every turn. Gold now wins two squares on turn 10. Repeating that formation three times reaches conquest.

**Can a blocked move win a battle?** Leave deployment untouched. Hold through turn 6, step to B5 on turn 7, hold on turn 8, then choose C5 on turn 9. Hold for the rest of the battle.

<details>
<summary>Why the C5 order matters</summary>

Your king and a Red knight both want C5. Neither gets it. This keeps the knight in bow range for a second hit. Your archer drops it on turn 10. Gold wins a square on turn 14 with just one point of king health. Rewind to turn 9 and try a different choice.

</details>

## Project map

| Path or command | Purpose |
|---|---|
| `shared/game.ts` | Pure turn resolution, targeting, values, territorial scoring and practice opponent |
| `shared/protocol.ts` | Practice requests and snapshot types |
| `server/` | Node HTTP host, validated sessions, deadline handling and rewind history |
| `client/` | Browser controls, SVG symbols, board and field guide |
| `test/` | Rules examples, deployment and clock checks, HTTP tests and simulation |
| `npm.cmd test` | Compile and run the Node test suite |
| `npm.cmd run simulate` | Run 1,000 repeatable random Gold formations with a stationary king to flag unusual outcomes |
| `npm.cmd run build` | Compile TypeScript to ignored `dist/`. Restart after changing server code and reload after changing client code. |

The simulation deliberately uses weak play. Its counts cannot estimate human win rates. The two experiments above double as regression tests. When changing a rule, check whether their outcomes should change too.

## Scope of this build

This is **single-player local practice**. The Node server is bound to loopback. Each page load creates a new in-memory war. There are no accounts, durable saves, public rooms or human matchmaking. The server checks elapsed deadlines on each request and catches up missed turns. Refreshing starts over. The opponent uses the same formation each battle, so repeating an opening can solve it.

The board size, single health bar, retreat triggers, 24-turn draw, six-square target and fresh deployments are experiments. All artwork here is provisional. No legacy assets, dependencies, credentials or network services are needed. The [plan](PLAN.md) covers the path to two-player matches and a production art and audio direction.
