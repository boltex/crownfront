import { king, recruitCount } from "../shared/board.js";
import type { Cell, Follower, Side } from "../shared/board.js";
import { buy, freeCells, place } from "../shared/game.js";
import type { Battle } from "../shared/game.js";
import { distanceSquared } from "../shared/tactics.js";
import type { Opponent } from "./opponent.js";
import { variations } from "./variations.js";

// Write each opening from Gold's side on the default field. One entry per
// purchase, in activation order. Both Wolves come from the same purchase.
export type Square = `${"A" | "B" | "C" | "D" | "E"}${1 | 2 | 3 | 4 | 5 | 6 | 7}`;
type Purchase = [Exclude<Follower, "wolf">, Square] | ["wolf", Square, Square];
export type Opening = { id: string; name: string; king: Square; plan: string; purchases: Purchase[] };

export const openings: Opening[] = [
  {
    id: "wall", name: "Iron Wall", king: "A4",
    plan: "Squires equip the Knights before they advance. Paired Healers follow the centre.",
    purchases: [
      ["pikemen", "E4"], ["squire", "D3"], ["knight", "E3"], ["squire", "D5"], ["knight", "E5"],
      ["guard", "E2"], ["guard", "E6"], ["healer", "C4"], ["healer", "C5"], ["archer", "D4"],
    ],
  },
  {
    id: "pack", name: "Hunting Pack", king: "A4",
    plan: "Beasts pounce first. Wolves close the flanks while Amazons pick off wounded targets.",
    purchases: [
      ["beast", "E4"], ["wolf", "D2", "D6"], ["beast", "E2"], ["beast", "E6"],
      ["amazon", "D3"], ["amazon", "D5"], ["wolf", "C2", "C7"], ["wolf", "D1", "D7"],
    ],
  },
  {
    id: "battery", name: "Royal Battery", king: "A4",
    plan: "The King can crew both Catapults. Guards and bowmen buy time for the first volley.",
    purchases: [
      ["catapult", "A3"], ["catapult", "A5"], ["guard", "D3"], ["guard", "D5"],
      ["archer", "C3"], ["archer", "C5"], ["pikemen", "D4"], ["priest", "B4"], ["elf", "C4"],
    ],
  },
  {
    id: "arcane", name: "Arcane Order", king: "A4",
    plan: "Each Sorcerer opens with a Wizard bonus. The front line avoids conducting lightning.",
    purchases: [
      ["sorcerer", "D3"], ["wizard", "E3"], ["sorcerer", "D5"], ["wizard", "E5"],
      ["monk", "E4"], ["monk", "E2"], ["beast", "E6"], ["shaman", "C4"], ["efreet", "D4"],
    ],
  },
  {
    id: "restless", name: "Restless Dead", king: "A4",
    plan: "Ghosts disrupt first contact. Necromancers get the first chance at bones before the Ghouls.",
    purchases: [
      ["ghost", "E4"], ["zombie", "E3"], ["zombie", "E5"], ["necromancer", "D3"],
      ["necromancer", "D5"], ["ghoul", "E2"], ["ghoul", "E6"], ["ghost", "D4"],
      ["zombie", "D1"], ["zombie", "D7"],
    ],
  },
  {
    id: "vanguard", name: "Vanguard", king: "B4",
    plan: "Spend the full purse. Rush Barbarians down the outer lanes while the centre fights.",
    purchases: [
      ["sorcerer", "D1"], ["barbarian", "E1"], ["sorcerer", "D7"], ["barbarian", "E7"],
      ["samurai", "E4"], ["ogre", "E3"], ["monk", "E5"], ["efreet", "D4"],
      ["mercenary", "D2"], ["mercenary", "D6"], ["amazon", "D3"], ["amazon", "D5"],
    ],
  },
  {
    id: "treasury", name: "Royal Treasury", king: "A4",
    plan: "Save half the starting purse. A small escort protects the King while a Leprechaun hunts coins.",
    purchases: [
      ["guard", "C4"], ["elf", "C3"], ["elf", "C5"], ["pikemen", "D4"],
      ["healer", "B4"], ["leprechaun", "D2"],
    ],
  },
  {
    id: "disruption", name: "Disruption", king: "A4",
    plan: "Ghosts and Fairies interrupt the front. A Witch follows a Flagbearer into contact.",
    purchases: [
      ["ghost", "E3"], ["ghost", "E5"], ["fairy", "D2"], ["fairy", "D6"],
      ["flagbearer", "E4"], ["witch", "D4"], ["automaton", "E2"], ["automaton", "E6"],
      ["monk", "D3"], ["archer", "C4"], ["amazon", "D5"],
    ],
  },
];

// Experimental layouts can be replayed by name. Never put them into mix.
export const experiments = openings.flatMap(variations);

function deployOpening(b: Battle, side: Side, opening: Opening) {
  const { width, height } = b.settings;
  const free = freeCells(b, side);
  // Rotate the whole formation, including tie breaks, through 180 degrees.
  // A/B stay near home, C/D/E follow the front and row 4 stays central.
  const orient = ({ x, y }: Cell) => side === "gold" ? { x, y } : { x: width - 1 - x, y: height - 1 - y };
  if (side === "red") free.reverse();
  function deploy(id: string, square: Square) {
    const file = square.charCodeAt(0) - 65;
    const target = orient({
      x: file < 2 ? file : width / 2 + file - 5,
      y: Math.floor((height - 1) / 2) + Number(square[1]) - 4,
    });
    // Smaller boards and pillars can displace a piece. Earlier slots have priority.
    const cell = free.reduce((best, c) => distanceSquared(c, target) < distanceSquared(best, target) ? c : best);
    if (!place(b, side, id, cell)) throw new Error("Invalid deployment in " + opening.name);
    free.splice(free.indexOf(cell), 1);
  }

  deploy(king(b.reserve, side)!.id, opening.king);
  for (const [role, ...squares] of opening.purchases) {
    if (recruitCount(role) > free.length) break;
    const start = b.reserve.length;
    if (!buy(b, side, role)) break;
    const recruits = b.reserve.slice(start);
    recruits.forEach((unit, i) => deploy(unit.id, squares[i]!));
  }
}

// Only replace the first deployment. Reuse the chosen King's order policy
// and normal reinforcement decisions, including all surviving pieces.
export function withOpening(opponent: Opponent, id?: string): Opponent {
  if (id === undefined) return opponent;
  const fixed = openings.find(o => o.id === id) ?? experiments.find(o => o.id === id);
  if (!fixed && id !== "mix") throw new Error("Unknown opening. Choose mix or " + openings.map(o => o.id).join(", "));
  return {
    ...opponent,
    name: opponent.name + " / " + (fixed?.name ?? "Mix"),
    deploy(battle, side, random) {
      if (battle.round > 1) return opponent.deploy(battle, side, random);
      deployOpening(battle, side, fixed ?? openings[Math.floor(random() * openings.length)]!);
    },
  };
}
