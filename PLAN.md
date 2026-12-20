# Crownfront · Design and development plan

**Working title · Rules revision 2 · 18 December 2026**

> You place the army. You play the king. How much ground will you give up to keep the crown?

[Play locally](README.md) · [Prototype evidence](docs/prototypes.md) · [Decisions still open](#decisions-still-open) · [Roadmap](#roadmap)

This is a developer document. It describes behaviours and values kept out of the player interface.

## What changed after the first playtest

**Plan together, act in sequence.** Both kings commit an order for the same turn. The first piece changes the board that the next one sees. A blow can silence a later action, an empty square can become a melee encounter and a spell can put another piece at the head of the line. This is the heart of the design.

The first build froze targets and combined damage. Its C5 collision and D6 deployment examples belong to that build. They no longer predict the outcome. The playable revision restores the original preference for alternating sides, immediate effects and simple local navigation. The browser shows this same order, one action at a time.

**Discovery is part of play.** The whole board is visible. The player learns what a piece does by watching it. The Field Guide and selection cards tell stories. Keep targeting logic, future plans, damage numbers, remaining health, wound indicators and healing limits out of normal play. A report of visible events, a slower replay and practice rewind help players test their own theories.

A **turn** starts with two orders and ends after the last action or an interruption. A **battle** is one round on the current field. A **war** continues across battles until a king falls or retreats into the sea.

## Rules in the playable build

### 1. Deployment and orders

- The practice field is 10 × 7. Gold deploys in A–E and Red in F–J. Each side has one king and four followers. First deployment is untimed. Try formation presets before imposing a deployment deadline.
- A king holds, steps one square in eight directions, strikes an adjacent opponent, or exits through its home edge. An order names a square. At execution the king steps into an empty square or attacks its current enemy occupant without advancing. The first king can therefore dodge by vacating a square, or arrive first and be struck by the second king.
- The practice opponent chooses from the board before either order is executed. In timed mode, the last valid order received before the server's five-second deadline stands. Missing input holds. Untimed practice commits immediately when Gold chooses.
- The current practice bot can panic and run into the sea when it has no knights or archers left. This lets a solo player test a coastal victory. It is a bot decision. A human king is always free to stay.
- The prototype rejects stepping onto a friendly piece, leaving a side edge, jumping and submitting an order from an earlier turn.

### 2. Initiative and interruptions

1. Gold leads the first turn. The lead alternates every turn and carries into the next battle. Build each side's list with king first, then stable roster slots. Interleave the lists, then finish the longer one.
2. Take the next living piece. Only now choose its action from the current state. Resolve movement, combat, healing or retreat immediately. Removed pieces lose any pending actions.
3. A Sorcerer can insert an eligible ally's action immediately after its own. The ally keeps its ordinary slot, whether it already acted or is still waiting. Re-evaluate from the current board on each activation. Excluding kings and other Sorcerers bounds the chain.
4. A king's death ends the war on that hit. A king stepping off the rear ends the battle on that step. Discard all later actions. If both kings try to leave, the first to act leaves first. Losing all followers does not force a king off the field.
5. Record each visible action as it happens. Playback and rewind must reproduce its actual order. Never let animation timing choose a winner.

### 3. Wounds and recovery

Each unit owns four independent current values and four maximum values. A unit dies the moment **any current value reaches zero or falls below it**, just as in the original demos.

| Role | Starting L / C / F / E | Effect per successful action |
|---|---|---|
| King | 80 / 80 / 80 / 80 | Deals 17 / 17 / 1 / 1 |
| Knight | 170 / 130 / 100 / 60 | Deals 25 / 10 / 1 / 1 |
| Archer | 100 / 80 / 80 / 100 | Deals 10 / 2 / 1 / 1 |
| Healer | 80 / 50 / 90 / 100 | Restores up to 16 / 15 / 10 / 5 |
| Sorcerer | 50 / 70 / 130 / 130 | Grants one immediate activation |

L is laceration or piercing, C is contusion or impact, F is fire and E is electricity. A piece is wounded if any current value is below its own current maximum. Check all four channels, including an isolated cut. The old Python early return is corrected.

**Healing fatigue.** For each wounded channel, lower its maximum by one, then add the healing amount capped at that new maximum. A full channel stays untouched. A cut at 79/80 becomes 79/79. A deeper cut at 60/80 becomes 76/79. Further healing can restore less over time. This applies separately to every healing action, including extra actions. A healer acting early can save a king. A later healer cannot revive one.

**Between rounds.** On-board survivors retain all eight values. When a withdrawn or displaced reserve returns, reset current and maximum values to the original profile. A fresh recruit starts at full values.

### 4. Piece rules for implementation

- **Navigation.** Use squared Euclidean distance to find the nearest target, breaking ties by its stable roster slot. Check range by the larger axis difference. Walk one step in the sign of each coordinate difference. If blocked, try clockwise one eighth-turn, counterclockwise one, then two in each direction. Backing away tries the full compass. Hold if no candidate works. Preserve this local behaviour even when a longer route exists.
- **Knight.** Close on the nearest enemy or strike at contact. If the last friendly knight is below any threshold in 55 / 55 / 35 / 35, head home instead.
- **Archer.** Retreat under the same thresholds regardless of other archers. Otherwise back off at contact, shoot through range three, or approach. Allies do not obstruct arrows in this build.
- **Healer.** Seek the nearest wounded non-healer ally, including the king. Heal at contact. Otherwise follow the nearest combatant or king. Test stacking later. The current formation limit is one healer.
- **Sorcerer.** Seek the nearest friendly piece other than a king or Sorcerer. Cast within two, approach from farther away, or retreat without an eligible ally.
- **Ordinary retreat.** Move toward the home edge, then exit to reserve on the next retreat action from that edge. Reconsider eligibility at each activation. A follower leaving has no immediate effect on the front.

### 5. The moving front and the sea

- The retreating king enters reserve and its opponent wins the battle. Count the furthest currently surviving **winner**, including the king and support pieces. A dead scout's earlier high point and the losing army's positions do not count.
- The centre lies between E and F. Gold reaching H gains three files. Red reaching C gains three in the opposite direction. Award at least one even when all winners are behind the line. Translate all remaining pieces by the opposite distance. The leading winner normally lands on E for Gold or F for Red.
- **Example.** Red withdraws. Gold leads on H and the front was −2. The front becomes +1 and everyone shifts three files left. A Gold archer on B joins the reserve. A Red knight on C dies. A survivor on D moves to A with its wounds unchanged.
- Clamp the signed front to **±24** for this test. If the last advance would overshoot the coast, slide only by the land remaining. Reaching the coast grants the defender a last stand. A king choosing to step off its home edge while already backed against the sea loses the war immediately. There is no reserve, shift or next battle for that exit.
- After a normal withdrawal, survivors keep their shifted squares, even behind enemy lines. Returning reserves keep their identities and roles. They receive suggested free home squares and can be repositioned. Dead followers have no reserve entry. Vacancies receive new recruits under the provisional practice economy. This keeps both armies playable while we decide the cost of losses.

## Playback and server design

The Node engine builds an ordered event list and a final snapshot. An event identifies the actor and its position **at that instant**, plus any destination, target, death, exit or field shift. Later activations cannot change an earlier event. The browser starts from the last visible board and animates each event once. Replaying a turn never submits another order.

- **Orders.** Keep the options around the king. Mark the king’s own square for Hold. On the home file, show a withdrawal arrow just off the board in the same row. At the coast, turn it red and warn that retreat ends the war.
- **Pacing.** Allow 400 ms per activation, including holds. Show the current actor, play a short sound alongside the motion or effect, then show the changed board. A shift gets 500 ms. The suggested first turn has eleven activations, about 4.4 seconds. Untimed replay uses 800 ms per activation. Skip stops sound and animation and lands on the same server snapshot.
- **Clock.** Local practice waits for playback acknowledgement before opening the next five seconds. A sleeping tab can miss one order. For multiplayer, set a server-owned playback interval from the public event list and broadcast the next deadline. A stalled client must not hold the room open indefinitely.
- **Information.** Normal snapshots and events omit health and stats. The browser receives public coordinates and legal king controls. Only the local developer session includes current and maximum values. Keep developer access separate from any future competitive service.
- **Recovery.** Keep 100 undo points per local battle. Rewind restores initiative, front, units, damage and reserves together and turns off the timer. A new battle clears the history. For online matches, store versioned formations and accepted orders. Rebuild with the same rules version and reconnect with a public snapshot.

## Decisions still open

| Priority | Question | Next experiment |
|---|---|---|
| 1 | Can players follow the second half of an action sequence? | Watch five people play the first two turns at 400 ms. Ask which piece moved twice, what changed and whether replay helped. Compare with sound muted and with the previous 200 ms pace. |
| 2 | How much control should players have over activation order? | Compare fixed roster slots with deployment order. Keep alternating sides and the two kings first. Measure side advantage by swapping openings. |
| 3 | What makes a reserve valuable? | Compare free replacement with a finite purse and a reinforcement allowance. Track deliberate retreats, retained wounds, lost pieces and comeback rates. |
| 4 | Can healing or fleeing still stall a battle? | Run repeated encounters with multiple healers and spellcasters. Log loops in development. There is no arbitrary turn-24 draw in the current build. Decide on a truce or repetition rule if needed. |
| 5 | Is the continent the right size? | Measure turns and battles to reach the coast. Compare 24 and 32 with the same armies. Count regicides, successful escapes and coastal reversals separately. |
| 6 | How much can be discovered in one session? | Start without explanations. Ask players to describe one pattern they noticed and try to exploit it in a rematch. Test keyboard, touch, sound off and reduced motion. |

## Roadmap

| Stage | Work | Evidence to advance |
|---|---|---|
| 0 · Local practice | Implement alternating turns, four health channels, extra activations, retreat, sliding terrain, reserves, clock, replay and rewind. | Current build. Exercise both directions of the front, death at zero HP, interrupted actions and restoration from reserve. |
| 1 · Readability | Tune timing first, then initiative and army size. Preserve discovery. | Players can identify the decisive actions and intentionally change a later outcome without a rules overlay. |
| 2 · Two human players | Add guest invite rooms over WebSockets, private deployment, shared deadlines, private acknowledgements, reconnection and a versioned event log. | Test latency, late and duplicate orders, sleeping tabs and disconnects in separate browsers. Confirm identical playback and no leaked orders or stats. |
| 3 · Campaign economy | Tune reserves, reinforcement costs, morale and front distance. | Verify both routes to victory, a comeback from the coast and a line pushed back through zero. |
| 4 · Polished battle | Finish one arena, five roles, two sides, effects, sound, onboarding and rematch. | Recognise both kings, sides and the decisive event at actual phone and desktop sizes. Profile the slowest supported device. |
| 5 · Expand deliberately | Recover wolves, samurai, mercenaries and elves. Then test undead conversion, corpses and summons. | Decide when new actors join the queue. Test a wolf's second step, a sweep interrupted by regicide and two casters reaching the same body. |
| 6 · Public test | Plan hosting, recovery, matchmaking, privacy, moderation, licensing and working-title clearance. | Load-test rooms, restart recovery and version rollback. Check accessibility, localisation and device support. |

## Art, motion and sound

Treat the current board as a disposable usability study. Keep a hint of a chessboard, a strong crown silhouette and room for fantasy characters. Choose a camera and actual on-screen piece size before commissioning a full set.

| Direction to compare | Small experiment | Main risk |
|---|---|---|
| Illuminated war map | Painted top-down figures, inked terrain and heraldic banners. Use Inkscape for shapes and GIMP for paint. | Ornament can compete with movement and the active piece. |
| Sculpted tabletop | Orthographic Blender miniatures, painted bases, soft contact shadows. Try a pre-rendered sheet beside a real-time model. | Foreshortening, pieces hiding one another and mobile cost. |
| Living storybook | Bold silhouettes with short hand-drawn poses and restrained magic. | Animation effort per new role and visual noise in crowds. |

Make the **same** crowded frame in each direction with a king, knight, archer, healer and sorcerer on both sides. Compare at phone size, in greyscale, with reduced motion and under a five-second timer. Score role recognition, team recognition, mood, production time and frame cost. Pick one direction and write a one-page style guide. Only then invest in the logo, final models, factions or a trailer.

- **Motion** — Highlight the current actor, then the effect and target. Keep each action distinct at 400 ms. Avoid health-dependent stances, threat forecasts and damage numbers. Avoid camera movement during input.
- **Audio** — The prototype synthesizes steps, hoofbeats, holds, bow and blade strikes, healing, casting, withdrawal and field movement. The speaker button mutes all effects. Test how well these cues help people follow a turn. Later, try order acceptance, a subtle final-second cue, a falling crown and quiet music that changes with the front. Provide separate music and effects levels and visual equivalents.
- **Access and onboarding** — Teach the controls in one short playable scene. Leave unit rules for players to discover. Give the opponent a distinct outline, support larger text and high contrast, show a visible focus ring, and keep untimed practice available. Test with sound off and one hand.


## Decision log

| Date | Decision |
|---|---|
| 17 Dec 2026 | Crownfront remains the working name. Browser and Node, autonomous armies, one king order per side and a moving front. Initial local experiment used simultaneous outcomes. |
| 18 Dec 2026 | Confirmed serial execution, alternating sides, extra actions, voluntary royal withdrawal, the coast, persistent survivors, four hidden wound tracks, declining healing limits and a lore-only Field Guide. |
| Next review | Evaluate the feel of the new sequence, how roster order is chosen, and how the cost of losing a piece should differ from saving it. |
