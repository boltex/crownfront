import { at, home, inside } from "./board.js";
import type { Cell, Piece, Side } from "./board.js";

import type { FieldSize } from "./settings.js";

// Pick targets by straight-line distance. Rules use steps() for attack and spell range.
export const distanceSquared = (a: Cell, b: Cell) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;

export function nearest<T extends Cell & { slot: number }>(actor: Cell, candidates: readonly T[]) {
  return candidates.toSorted((a, b) =>
    distanceSquared(actor, a) - distanceSquared(actor, b) || a.slot - b.slot)[0];
}

export type Movement =
  | { kind: "hold" | "withdraw" }
  | { kind: "move"; to: Cell };

type Terrain = { settings: FieldSize; units: readonly Piece[]; pillars: readonly Cell[] };

const compass = [[0,-1], [1,-1], [1,0], [1,1], [0,1], [-1,1], [-1,0], [-1,-1]] as const;
const approach = [0, 1, -1, 2, -2];
const backAway = [...approach, 3, -3, 4];

// Try the direct step, then alternate clockwise and counterclockwise sidesteps.
// Only a piece backing away will try the full compass. Never plan a longer route.
export function walk(actor: Cell, target: Cell, field: Terrain, direction: "toward" | "away" = "toward"): Movement {
  const sign = direction === "away" ? -1 : 1;
  const dx = Math.sign(target.x - actor.x) * sign;
  const dy = Math.sign(target.y - actor.y) * sign;
  const heading = compass.findIndex(([x, y]) => dx === x && dy === y);
  if (heading < 0) return { kind: "hold" };
  for (const offset of direction === "away" ? backAway : approach) {
    const [x, y] = compass[(heading + offset + 8) % 8]!;
    const to = { x: actor.x + x, y: actor.y + y };
    if (inside(to, field.settings) && !at(field.units, to) && !at(field.pillars, to)) return { kind: "move", to };
  }
  return { kind: "hold" };
}

// Both a retreat and a Barbarian's march allow the same sideways detours.
export function walkToEdge(actor: Cell, side: Side, field: Terrain): Movement {
  return walk(actor, { x: home(side, field.settings), y: actor.y }, field);
}

export function retreat(actor: Piece, field: Terrain): Movement {
  if (actor.x === home(actor.side, field.settings)) return { kind: "withdraw" };
  return walkToEdge(actor, actor.side, field);
}
