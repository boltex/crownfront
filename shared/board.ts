// Public board vocabulary. Combat rules and health stay on the server.
import type { FieldSize, WarSettings } from "./settings.js";

export const FOLLOWER_COST = 1;
export const RECRUITS = ["knight", "mercenary", "archer", "elf", "wolf", "samurai",
  "healer", "sorcerer", "zombie", "necromancer", "guard", "pikemen", "ghoul",
  "shaman", "squire", "flagbearer", "barbarian", "wizard", "fairy", "witch"] as const;
export const ROLES = ["king", ...RECRUITS, "skeleton", "berserker"] as const;
export type Role = typeof ROLES[number];
export type Follower = typeof RECRUITS[number];
export const recruitCount = (role: Follower) => role === "wolf" ? 2 : 1;
export type Side = "gold" | "red";
export type Cell = { x: number; y: number };
export type Order = Cell | "withdraw";
export type Piece = Cell & { id: string; side: Side; role: Role; asleep?: true };
export type LightningArc = { from: Cell; target: Piece };
export type Deployment = "survivor" | "reserve" | "recruit" | "raised" | "converted";
export type Result = { winner: Side; reason: "regicide" | "withdrawal" | "sea"; final: boolean };
export type Action =
  | { kind: "hold" | "withdraw" | "wake"; actor: Piece }
  | { kind: "sleep"; actor: Piece; target: Piece }
  | { kind: "charge" | "cooldown"; actor: Piece; to: Cell }
  | { kind: "polymorph"; actor: Piece; ally: Piece; enemy: Piece }
  | { kind: "move"; actor: Piece; to: Cell }
  | { kind: "hit" | "heal" | "cast" | "equip"; actor: Piece; target: Piece; lethal?: boolean };
export type Event = Action
  | { kind: "raise"; actor: Piece; target: Piece }
  | { kind: "devour"; actor: Piece; target: Cell }
  | { kind: "convert"; actor: Piece; target: Piece; zombie: Piece }
  | { kind: "transform"; actor: Piece; role: "berserker" }
  | { kind: "sweep"; actor: Piece; hits: { target: Piece; lethal: boolean }[] }
  | { kind: "lightning"; actor: Piece; hits: (LightningArc & { lethal: boolean })[] }
  | { kind: "shift"; gain: number; banked: Piece[]; lost: Piece[] };

export const other = (side: Side) => side === "gold" ? "red" : "gold";
export const home = (side: Side, size: FieldSize) => side === "gold" ? 0 : size.width - 1;
export const atSea = (front: number, side: Side, settings: WarSettings) =>
  (side === "gold" ? -front : front) >= settings.coast;
export const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
export const inside = ({ x, y }: Cell, size: FieldSize) =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < size.width && y >= 0 && y < size.height;
export const square = ({ x, y }: Cell) => String.fromCharCode(65 + x) + (y + 1);
export const at = <T extends Cell>(units: readonly T[], cell: Cell) => units.find(u => same(u, cell));
export const king = <T extends Piece>(units: readonly T[], side: Side) => units.find(u => u.side === side && u.role === "king");
export const steps = (a: Cell, b: Cell) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
export const friendlyHalf = (cell: Cell, side: Side, size: FieldSize) =>
  side === "gold" ? cell.x < size.width / 2 : cell.x >= size.width / 2;

export const shatters = (piece: Piece) => piece.role === "skeleton";

// Pillars are terrain. They keep their place in the world even outside the viewport.
export function pillarsAfter(pillars: Cell[], event: Event): Cell[] {
  if (event.kind !== "shift") return pillars;
  return pillars.map(({ x, y }) => ({ x: x - event.gain, y }));
}

// Each entry is one body, even off screen. A shattered skeleton leaves any
// bodies that were already underneath it untouched.
export function fallenAfter(fallen: Cell[], event: Event): Cell[] {
  if (event.kind === "sweep" || event.kind === "lightning") {
    const bodies = event.hits.filter(h => h.lethal && !shatters(h.target));
    return [...fallen, ...bodies.map(({ target }) => ({ x: target.x, y: target.y }))];
  }
  if (event.kind === "hit" && event.lethal && !shatters(event.target)) {
    const { x, y } = event.target;
    return [...fallen, { x, y }];
  }
  if (event.kind === "raise" || event.kind === "devour") {
    const index = fallen.findIndex(body => same(body, event.target));
    return fallen.filter((_, i) => i !== index);
  }
  if (event.kind === "shift") {
    const bodies = event.lost.filter(u => !shatters(u));
    return [...fallen, ...bodies].map(({ x, y }) => ({ x: x - event.gain, y }));
  }
  return fallen;
}

type Board = { units: readonly Piece[]; pillars: readonly Cell[]; settings: FieldSize };

// Count only the visible part of the continent. Never fill the last free
// square with a follower while the king is waiting in reserve.
export function deploymentSpace({ units, pillars, settings }: Board, side: Side) {
  const onSide = (c: Cell) => inside(c, settings) && friendlyHalf(c, side, settings);
  const free = settings.width / 2 * settings.height - units.filter(onSide).length - pillars.filter(onSide).length;
  return free - (king(units, side) ? 0 : 1);
}

export function legal({ units, pillars, settings }: Board, side: Side, order: Order): boolean {
  const k = king(units, side);
  if (!k) return false;
  if (order === "withdraw") return k.x === home(side, settings);
  return inside(order, settings) && !at(pillars, order) && steps(k, order) <= 1 &&
    (same(k, order) || at(units, order)?.side !== side);
}
