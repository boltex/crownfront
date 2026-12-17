# Crownfront · Design and development plan

**Working title · First design pass · 17 December 2026**

> You place the army. You play the king. Win ground across successive battles, or risk everything to strike down the other crown.

**Start here** — [Run the practice game](README.md) · [Explore both original prototypes](docs/prototypes.md) · [Review the decisions](#decisions-to-make-first) · [Plan the next build](#roadmap)

## The game worth testing

Two players see the whole field. Each has five seconds to give **one order**. A king can hold, step one square in any direction, or strike an adjacent enemy. The army follows simple rules that both players can learn. The server keeps orders secret until the deadline, then resolves the turn for both sides.

Imagine your wounded king beside a friendly healer. An enemy knight is one step away. You could fall back, but moving towards your own archer might draw the knight into bow range. If you can predict **why** the knight will turn, one small move feels like commanding an army. If you cannot, the same move feels like watching dice roll. That is the first design test.

### What to preserve from your conversation

- **Before a battle**, choose a limited force and place it carefully. The enemy's formation matters. Placement should create several viable plans.
- **During a turn**, only the king takes orders. The board is small, fully visible, and lightly chess-inspired. Each other piece has one readable action. The suspense comes from the other king's choice and the interactions between simple behaviours.
- **After a battle**, when a side is gone or has fled through its rear, the winner pushes the front according to how far it reached. The new line becomes the origin for the next battle.
- **Across the war**, reach the territorial objective or kill the other king. A dead king ends the entire war immediately, even one square short of conquest. There is no replacement king.
- **For the audience**, make the first move obvious to a newcomer and the fifth rematch interesting to a strategist. Preserve time to learn with an untimed practice mode.

A **turn** is one pair of orders. A **battle** runs from deployment to a withdrawal or defeat. A **war** spans battles on one signed territorial track. These names replace the ambiguous *round* and *game* in the earlier sources.

## What the first build already shows

Try [two reproducible experiments](README.md#two-experiments-worth-trying) in local practice. In the default opening, holding every turn loses the king on turn 11. Changing just the D6 knight's deployment to E2 turns that into two squares for Gold. Keeping the original formation and contesting C5 on turn 9 after a step to B5 on turn 7 also wins ground. The king **fails to move** at C5, keeping a hostile knight in bow range for a second shot.

That last example is worth watching over someone's shoulder. Can they foresee the collision? Do they feel they bought time for the archer, or think the game ignored their click? Let their answer guide the next change to the movement preview.

The practice opponent initially rushed the king into combat. In a repeatable 1,000-formation check with Gold holding, only 5 deployments yielded ground for Gold. After moving two Red starting pieces and making the Red king fall back when wounded or short of escorts, that rose to 74. These are smoke tests against a scripted opponent with random Gold formations. Human playtesting is still needed.

## Decisions to make first

Everything in the trial column is reversible. The practice build deliberately compresses the war. The detailed [source review](docs/prototypes.md) distinguishes actual behaviours, unfinished code and notes.

| Priority | Open question | Trial and evidence to collect |
|---|---|---|
| 1 | **How can a player lose ground while keeping the king?** Python allows a king to step off the rear edge into reserve. A king who must stay until everyone dies makes conquest nearly impossible. | Try voluntary withdrawal at the home edge plus automatic evacuation of the king and support when the last fighter falls. Compare with a version where the king must walk home under fire. Count escapes, intentional sacrifices and regicides. |
| 2 | **When does an attack connect?** The demos can move the king before another piece chooses. | Lock targets from the starting board. All attacks and eligible heals land together, then survivors move. Ask players whether they expected a sidestep to dodge a sword. If most do, test movement before targeting as a separate rules version. |
| 3 | **Which square did we win?** Furthest ever reached, last surviving position, or the king's position? | Start with the deepest surviving winner at battle close. Keep a one-square minimum. Compare with a high-water mark using a wolf that sprints ahead and dies. A disposable scout should not decide every campaign. |
| 4 | **How long is a satisfying war?** Python checks strictly beyond ±16. The later idea suggests 100 or 256. | Try ±6 in practice, then ±16 on a larger field. With a mean advance of 3 even 100 takes 34 straight wins. Measure battle length and reversals before choosing a long campaign target. |
| 5 | **What travels with the line?** Old code shifts survivors and corpses. Reserves return healthy. | Start with fresh formations each battle. Then compare against sliding survivors with persistent wounds and one free reserve deployment. Watch whether the first win predicts the whole war. |
| 6 | **How much can I read in five seconds?** Both demos use a 16 × 16 board and 50 starting gold. | Start with 10 × 7 and four followers per king. Compare 12 × 8 and 16 × 16 on a phone and desktop. Test 5, 8 and untimed seconds. Track missed orders separately from deliberate holds. |

**Recommended first decision** — Test withdrawal before balancing damage. A king who can always escape may make regicide irrelevant. A king who never can may erase the territorial game. This choice changes the value of every piece.

### A scoring example you can challenge

On a ten-file field, Gold begins on A–E and Red on F–J. A Gold knight reaches I but dies. When Red retreats, Gold's leading survivor is on H. Count F, G, H for **+3**, not the dead knight's +4. A prior line of −2 becomes +1. A Red win ending on C would subtract 3. Never award distance to both sides in one battle.

## A proposed rules contract

Use this as a testable starting point. Record accepted changes with a rules version, an example and a test.

1. **Deploy.** Validate one king, a legal force, unique cells and home territory. In multiplayer, try sealed deployment for 30 seconds, then reveal both armies. A valid default formation avoids an accidental forfeit. Compare with visible placement and alternate picks.
2. **Plan.** Present the same snapshot to both clients. Keep each player's last legal order received before the server deadline. Missing input holds. Check the seat, battle, turn and order revision. Reject stale or impossible commands without erasing a valid choice.
3. **Choose.** Every actor alive at the start chooses once. Use eight-direction step distance, then geometric proximity and a declared tie-break. No array order, wall clock, network arrival order or random choice in the simulation.
4. **Resolve.** Sum attacks and healing on starting targets. A healer can save a wounded unit in the same exchange. A unit killed now still delivers its chosen blow. Remove casualties together. One fallen king ends the war, two mean a draw. Skip all later scoring on regicide.
5. **Move.** A step needs an initially empty, in-bounds destination. No following into vacated squares or swapping. A contested destination stops all surviving claimants. Crossing diagonals can pass. A strike never also moves the attacker. Check retreats after damage.
6. **Score.** With both kings alive, resolve withdrawal, simultaneous rout or stalemate, then update the signed front once. Crossing or reaching the target ends the war. Otherwise show the reason, preview new ground and redeploy.
7. **Explain.** Show who struck, who healed, why a piece stayed, and what changed the front. Keep the final board inspectable. Animation can shorten or skip without changing the result.

### Piece behaviour and unresolved exceptions

| Role | First readable rule | Decision to test |
|---|---|---|
| King | Hold, step, or strike an adjacent enemy without advancing. Low health. | Is withdrawal a separate action, automatic, or triggered by stepping off? Should a king count toward distance? |
| Knight | Strike a touching enemy, otherwise close on the nearest. | Bring back courage while another knight survives? Test two wounded knights against one. |
| Archer | Back away at contact, shoot at distance 2–3, otherwise close. | Can arrows cross allies or terrain? If cornered, hold or use a weak dagger? |
| Healer | Seek the closest injured non-healer, heal at contact, otherwise escort a fighter. | Permit healing the king? Can stacked healers stall indefinitely? Compare single HP with the original four wound tracks before adding armour. |
| Mercenary and elf | Reuse melee and bow targeting with different morale. | Does paying less compensate for retreating earlier? Give each an unmistakable retreat tell. |
| Wolf and samurai | Test speed and area damage separately. | Can two steps form one sprint with no attack? Does a sweep consume the whole turn? |
| Zombie and necromancer | Test conversion first, then contested corpses and raised skeletons. | Resolve only after checking kings. Reserve each corpse once, define credit on joint kills, and delay new actors until next turn. |
| Sorcerer and later magic | Prototype an ally boost after the basic roster is legible. | Compare a bounded next-turn bonus with the old immediate extra turn. No recursive casts or second king order. |

**Still open** — fixed slots versus gold and duplicate limits, post-battle income, reserve capacity, neutral blockers, pathfinding around a crowd, side symmetry in ties, previewing enemy intent, repeated positions, mutual retreats, disconnect grace, surrender, and whether the war can span sessions. Keep the legacy wishlist in the archive until a specific playtest needs it.

## Roadmap

| Stage | Build in order | Evidence to advance |
|---|---|---|
| 0 · Recovery and practice | Read both games. Build a deterministic TypeScript resolver, a local Node host and a browser board with deployment, an opponent and rewind. | From a clean checkout, build and test. Play a move, rewind and branch. Demonstrate regicide and territorial progress independently. |
| 1 · Prove the hook | Build three short positions below. Compare withdrawal rules, targeting order and clock length one at a time. Add reason labels to confusing outcomes. | At least four of five first-time testers predict a knight, archer and healer action after one teaching battle. Record where they hesitate and whether they ask for another game. |
| 2 · Two human players | Add guest invite rooms, private formation drafts, server deadlines, order acknowledgements, reconnection and a versioned event log. | Two separate browsers survive late, duplicate and reordered messages, tab sleep and reconnect. Neither sees the other's uncommitted order. Replaying a match reproduces the final board. |
| 3 · The moving war | Show the physical slide and reserve tray. Compare fresh deployments with persistent survivors, then tune spending, morale, line distance and anti-stall rules. | Both victory paths occur in human matches. Test a comeback, simultaneous escape, exact threshold and a winning side pushed back across zero. Agree on a session-length target. |
| 4 · One polished battle | Produce one finished arena, four readable roles, two sides, animation, sound, onboarding and a rematch screen. Test on touch, mouse and keyboard. | At normal zoom, a newcomer can identify both kings, danger, time remaining and the decisive action without relying on colour or audio. Profile on the slowest supported device. |
| 5 · Expand deliberately | Add one distinctive role at a time, match history, training challenges and stronger bots. Decide if factions need unique rules. | New units create a counterplay choice. Automated mirrored matches and human replays show no dominant opening or endless loop. |
| 6 · Public test and release | Choose hosting regions, persistence and recovery, invite safety, moderation if chat exists, privacy and asset provenance. Add matchmaking only after measuring demand. | Load-test concurrent rooms and restart recovery. Test rollback against saved replays. Verify accessibility, localisation, licensing, working-title clearance and browser support before release. |

### Three positions for the next playtest

1. **The borrowed square.** Put a wounded king beside a healer and an enemy knight. Compare holding, striking and stepping away. Ask which piece will act, then rewind. Did the player understand why the king lived?
2. **The last bridge.** Put a king one move from home with a lone knight about to fall. Does choosing to escape feel clever? Replay with no automatic evacuation. Record whether a territorial loss ever feels preferable to staying.
3. **One square from victory.** Start one short of conquest. Give the losing side a lethal strike on the opposing king in the same exchange that costs its final fighter. The kill must end the war. Ask both players to explain the outcome.

## Engineering plan

- **Shared TypeScript.** Keep rules independent of network, DOM, animation, clocks and persistence. Pass state and orders in, return the next state and reasons. Preserve a stable unit identity through movement. Unit tests cover mirrored coordinates, input permutations, simultaneous kills, healing, collisions, blocked movement and victory precedence.
- **Node server.** Start with local HTTP practice. For live matches use one authoritative room per match over WebSockets. Use server time for acceptance, send remaining time and acknowledge the current revision privately. Store a rules version, starting formation and accepted orders. Derive outcomes on the server. Reconnect with the latest snapshot and subsequent events. Start in memory, then persist before inviting players who expect recovery.
- **Web client.** Keep rendering replaceable. Start with HTML, CSS and SVG. Use the same rule functions for legal highlights and practice explanations. Separate draft orders from accepted orders. Support pointer, keyboard and touch. Compare Canvas or WebGL only when the art trial or performance calls for it.
- **Quality and operations.** Test generated legal formations for overlaps, out-of-bounds movement, nontermination and side bias. Track timeouts, frame time, action readability and why battles ended. Save small reproducible cases with permission. Keep personal data out of gameplay logs. Simulate high latency, clock drift and disconnects before public play.

## Art, motion and sound

Treat the current board as a disposable usability study. Keep a hint of a chessboard, a strong crown silhouette and room for fantasy characters. Choose a camera and actual on-screen piece size before commissioning a full set.

| Direction to compare | Small experiment | Main risk |
|---|---|---|
| Illuminated war map | Painted top-down figures, inked terrain and heraldic banners. Use Inkscape for shapes and GIMP for paint. | Ornament can compete with movement and HP cues. |
| Sculpted tabletop | Orthographic Blender miniatures, painted bases, soft contact shadows. Try a pre-rendered sheet beside a real-time model. | Foreshortening, pieces hiding one another and mobile cost. |
| Living storybook | Bold silhouettes with short hand-drawn poses and restrained magic. | Animation effort per new role and visual noise in crowds. |

Make the **same** crowded frame in each direction with a king, knight, archer and healer on both sides. Compare at phone size, in greyscale, with reduced motion and under a five-second timer. Score role recognition, team recognition, mood, production time and frame cost. Pick one direction and write a one-page style guide. Only then invest in the logo, final models, factions or a trailer.

- **Motion** — Telegraph intent, resolve simultaneous actions in one readable beat, then let the board settle before the next decision. A threatened crown, collision and retreat need distinct shapes. Avoid camera movement during input.
- **Audio** — Start with order acceptance, a subtle final-second cue, bow, blade, heal, retreat and a unique falling-crown sound. Limit overlapping hits and prioritise king danger. Try a quiet musical layer that changes with the front. Provide separate music and effects levels, mute, and visual equivalents.
- **Access and onboarding** — Aim for one playable lesson before introducing the economy. Give the opponent a distinct outline, support larger text and high contrast, show a visible focus ring, and keep untimed practice available. Test with sound off and one hand.

## Decision log

Keep the next review short. Change a proposal here only when the design or playtest warrants it.

| Status | Decision | Reason or next evidence |
|---|---|---|
| Agreed direction | Crownfront is a working name. Browser play, Node server, single controlled king, simultaneous orders, two routes to victory. | From the linked title conversation and project brief. |
| Trial | Small practice battlefield, simplified health, fresh armies, short front, provisional symbols. | Remove distractions while testing whether one king order matters. |
| Next review | Choose how kings escape, what locks a hit, and what counts as ground. | Play the three positions above before expanding the roster. |
