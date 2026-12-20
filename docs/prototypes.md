# What survived from Game of War

Read alongside [the design plan](../PLAN.md). This is a source review of the two supplied folders. Line numbers refer to those copies. I read both Leo outlines as XML, checked the generated sources, and inspected the asset inventories. I did not run the old binaries, connect to the old host or import any files into Crownfront.

## How this evidence informs Crownfront

The 18 December design revision keeps the alternating order and intentionally simple movement. The design now resolves each action fully, including movement and death, before selecting the next one. The old sources mix immediate effects with deferred movement and death passes. The new event list preserves the exact order for playback. See [the current rules](../PLAN.md#rules-in-the-playable-build) for the implementation decisions. This archive contains mechanical spoilers.

## The most useful discoveries

- **There was already a way to lose a battle without losing the war.** The Python king can leave through its home edge. A king in the reserve bank counts as alive. A dead king with no reserve ends the match. This solves the apparent contradiction between eliminating the entire side and needing a surviving king for round two.
- **Where you finish matters.** The later code physically slides the battlefield. A surviving knight can start the next engagement on the new line with its wounds. A unit pushed behind the map goes into a bank by type, losing its individual state. Crownfront keeps identities in reserve and restores both current and maximum health on return.
- **The best unused tool was rewind.** The C++ source outlines saving the state before a war. Branching from an earlier turn in practice lets a player learn why their army acted as it did.
- **The design is larger than its implemented roster.** Both games have 53 numbered entries, including terrain, summons and a king. The Leo notes go beyond 52. Counting distinct finished combatants from the list of names would give a very misleading estimate.

## First prototype · `C:\prog\gow`

The first demo is C++ with Win32/OpenGL and the relative dependency `../Gleo/Gleo.h`. The small HTML files under `Doc` are essentially scaffolding. The useful design document is **XccGowTork.leo**, especially *Todo*, *States*, *Races*, *Categories* and *Garden of Eden*. The latter is a commented experiment with four parties, neutral obstacles and coordinates extending to 31. The active board constructor uses 16 × 16. Treat the larger scenario as an idea for a future stress test.

| Trail | What the code does | Where it stops |
|---|---|---|
| `xgow.h` · `CREATURE`, `RACEDATA`, `GAMEBOARD` | Separate species rule and sprite, party and owner, age, life state, position and intended position. A rules array dispatches by ID. | Most state sits on the drawing control. The code depends on the surrounding graphics toolkit. |
| `xgow.cpp` 724–845, 1157–1185, 2005–2053 | Local players place in opposite halves. Each starts with 50 gold. Use a banked piece first, otherwise pay one. A wolf purchase creates a second wolf in reserve. Done switches player, then interleaves forces. | Sequential placement gives the second player information. No network game here. |
| 899–1063, 1187 onward | Save positions, age the battle, call rules, mark deaths, count surviving sides, move living pieces, repaint. A click in the war state calls `DoWar`. | The loop computing advance has an empty shift body. Postwar leads to reset. The proposed 200-turn draw is a comment. |
| 1065–1080, 1865–1893 | Retreat can bank a living piece on its home edge. `RewindSave` lists gold, position, reserves, creatures and effects. | Rewind and load are stubs. |
| 3551–3842, 3843–4024 | The first dozen slots carry the prototype behaviours below, including the intentionally inert pillar. | Later functions are mostly comments or empty. `KingRule` at 3970 only describes player control. The Leo to-do explicitly mentions that gap, a second round, networking, healer groups and effects. |

## Rewrite · `C:\prog\pygow`

**GowTork.leo** retains much of the old C++ outline and to-do list. It adds Python and PHP nodes, a direction diagram, protocol notes and a separate clock sync reference. The inherited to-do list understates what the rewrite did. The client uses Python 2-era syntax, `tork` and `ogl`. Its UI includes options, lobby, chat, keyboard input, separate banks, corpses and animation. The preview text even cites Conway's Game of Life alongside chess and magic.

| Trail in `pygow.py` | Behaviour and implications |
|---|---|
| 1005–1022, 1216 onward, 2037–2209, 5292–5303 | Same four life pools and 16 × 16 board. Fifty gold per side at **match** start. Columns 0–7 against 8–15. King is free. The reserve is a count by race. Buying wolves still gives a pair. Local and remote placements use different spending code. |
| 1425–1640, 1679–1730, 2211–2424 | Placement messages are sent as actions. Player one coordinates phase changes and waits for acknowledgements. Timers are 30 seconds for deployment, 5 for orders and 2 for animation. Done may accelerate a phase. Missing one king at deployment forfeits, both absent means truce. The timeout check can just set a message. |
| 2303–2355, 2517–2934, 4085–4116, 5726–5757 | Kings lead the interleaved lists, with alternating preferred side. Direction 0 holds, 1–8 run clockwise from north. An ally blocks, an enemy takes melee damage and an empty square moves the king **immediately**. Space commits. A later actor can see a different board. |
| 2998–3052, 3621–3653, 3713–3734 | `winner` means fight, `winnerover` means war. Both dead kings give 999, a draw. `DoMovement` converts a step beyond the home file into a reserve. Counting sides before ordinary movement can delay recognition of the last exit. |
| 2371–2424, 2935–2996 | `MoveBoard` shifts live pieces and bodies, banks living pieces pushed out, and updates signed `BoardCenter`. It grants at least one square and checks strictly **past** ±16. A new prewar can follow. This is distinct from the 100 or 256 suggested later. |

### What to keep and what to correct

1. **Commit together, then alternate.** In both loops many effects mutate targets on the spot. A wolf steps early, a sorcerer can execute another rule inside its own, a zombie converts immediately, and a king can move before targeting. Alternating list order changes who benefits. Preserve the sequence. Freeze only the slots, resolve the two kings first, and interleave the rest. Insert extra actions immediately. Stop on king death or withdrawal.
2. **Local navigation is intentional.** `FindNearestEnemy` (3218) uses Euclidean distance and the first equal candidate in the list. `IsNear`, spells and bows (3165–3174) use square radii 1, 2 and 3. An archer can pick an enemy four squares straight ahead over one three diagonally away, then advance despite a legal shot. Crownfront keeps both metrics and the original short detours. Stable roster slots break equal distances.
3. **The Python wound check misses isolated damage.** C++ `IsWounded` (1415) returns after all four checks. The Python return at 3144 is inside the electricity check. An isolated cut can fall through. Most prototype attacks also nick electricity, which can hide this in play. Crownfront checks each pool against its current maximum. Health is private even though the engine can detect every wound. Healer grouping remains a stub in both old games.
4. **Symmetry breaks at the edge.** `MoveBoard` keeps x ≥ 0 on one side but x < 15 on the other, dropping a valid file. It scans all live pieces without filtering team. `do_doneanim` can call it even after a king kill, so the territorial check can overwrite a result. Crownfront handles both edges symmetrically and ends on regicide. A royal exit immediately awards the opponent an advance based on its own living pieces, at least one file. The shift banks displaced winners and kills displaced losers. At the coast, another retreat by the backed-up king loses the war.
5. **A menu can sell a statue.** The Python selector (2472–2505) can reach IDs beyond the first batch, skipping pillar and skeleton. The dispatch table (5334–5358) defaults every slot to the inert pillar and overrides 0–11 and 39. Build the shop from enabled, tested roles.
6. **A reserve can erase wounds.** A banked type is recreated at full base values. On-board survivors keep theirs. This can reward retreat, but also makes sliding a wounded unit out of view unusually valuable. The new rule reduces the maximum of each channel being healed by one before capping the heal. Reset all four maxima and current values for returning reserves. Retain both for survivors on the shifted board.

### Roster worth recovering

See `xgow.cpp` 3551–3842 and `pygow.py` 3775–4010, 4085–4116. L, C, F and E mean cuts/piercing, impact, fire and electrical/chemical damage. In both demos and Crownfront, a piece dies immediately if **any** pool reaches zero or falls below it. A knight starts at 170/130/100/60, the king at 80/80/80/80. The king deals 17/17/1/1.

| ID | Original signature | Current decision or remaining question |
|---|---|---|
| 0 · Zombie | Converts eligible lethal victims immediately. Skeleton, zombie and ghoul are exempt. | The lethal action identifies the killer. Decide when a converted follower first acts. Always settle regicide immediately. |
| 1 · Pillar | Passive obstacle, skipped in shop. | Does terrain block shots, movement or both? |
| 2–3 · Knight, mercenary | Melee. Below any of 55/55/35/35, a mercenary retreats. A knight checks that it is the last friendly knight too. | The knight rechecks each action. Healing can reverse a retreat before the home exit. Mercenary remains a future role. |
| 4–5 · Elf, archer | Back away from contact, shoot within three, otherwise approach. Elf shares the last-of-kind condition. | The archer tries the original compass detours and holds if trapped. Measure prolonged chases. Elf remains a future role. |
| 6 · Wolf | Bought in pairs, can step twice, checks again after step one. | Can it strike after sprinting? Test the second step against the updated board. |
| 7 · Healer | Seeks the nearest wounded non-healer ally, otherwise escorts an attacker. Adjacent heal of 16/15/10/5. | A heal before the lethal action can save a king. Only wounded channels lose one point of maximum each time. The trial keeps one healer per side. |
| 8 · Samurai | Hits all adjacent enemies and still attempts movement. | Is the sweep its entire action? |
| 9 · Sorcerer | Grants an extra action to another type, excluding the king in Python. | Insert the ally immediately while retaining its usual slot. Exclude kings and Sorcerers. Price it when recruitment costs are tested. |
| 10–11 · Necromancer, skeleton | Raises a free non-skeleton corpse in spell range as a friendly melee skeleton. | What if two casters choose the same body, or a unit steps onto it? |
| 39 · King | Low durability, manual hold, step or strike. Can escape via its own edge. | Issue the exit from the rear file. The first royal exit ends the round immediately. At ±24 the defender still has a last stand, then exiting into the sea is fatal. |

Save the more speculative sketches for later. The witch in *Races* swaps identities across teams, while the C++ function comment swaps the positions of two enemies. A shaman sacrificing its own health, a flagbearer drawing fire and a wizard conducting lightning through armour each deserve their own small experiment before growing the roster.

### Presentation now

The on-screen Field Guide holds only lore. During play, the report, animation and slower replay show past actions. Forecast arrows and visible health from the first TypeScript experiment have been retired. The separate local developer session can inspect all four pools. The original presentation ideas below are historical evidence.

### Network and presentation

- `gameservgow.php` 108–121, 412–418, 505–598 manages socket peers, lobby and two-seat rooms. It relays `/game` and has client-facing win/loss commands. Python batches `CP` and `KM` messages every half second (1082–1085, 1644–1695), identifies its own seat and runs the simulation at each end. A relayed early order could be read before the other player commits. The clock article in Leo is a reference. The actual clients schedule phases locally.
- Keep the visible phase rhythm, reserve tray, differentiated living/fallen pieces and directional king controls. The older folder has separate icons and masks. Python groups graphics into bitmap sheets and has horses, pulse, drawn sword and medieval WAV files. These are useful clues about intended cues. Neither old artwork, fonts, audio, server configuration nor credentials are needed by the new project.
