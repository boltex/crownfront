import { RECRUITS, type Follower, type Role } from "../shared/board.js";
import type { Pools } from "../shared/protocol.js";
import { profiles } from "../shared/stats.js";
import type { Battle } from "../shared/game.js";

// For isolated tests of a front shift, set the position one active turn
// into the battle, before any quiet turns already represented in the fixture.
export function afterProgress(b: Battle): Battle {
  return { ...b, turn: b.turn + 1 };
}

// Pick a specific offer in a scripted AI deployment even as the shop grows.
export const recruitDraw = (role: Follower) => (RECRUITS.indexOf(role) + .5) / RECRUITS.length;

export function damage(role: Role) {
  const power = profiles[role].damage;
  if (!power) throw new Error(`Expected a direct attack from ${role}`);
  return power;
}

// Tests specify the hits that should land. Keep targeting, armour and
// special effects explicit in the scenario, independent of the engine.
export function afterHits(hp: Readonly<Pools>, ...hits: (Role | Readonly<Pools>)[]) {
  const powers = hits.map(hit => typeof hit === "string" ? damage(hit) : hit);
  return hp.map((start, i) => powers.reduce((left, power) => left - power[i]!, start));
}
