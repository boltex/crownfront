// Public board vocabulary. Combat rules and health stay on the server.
import type { FieldSize, WarSettings } from "./settings.js";

export const FOLLOWER_COST = 1;
export const RECRUITS = ["knight", "mercenary", "archer", "elf", "wolf", "samurai",
  "healer", "sorcerer", "zombie", "necromancer", "guard", "pikemen", "ghoul",
  "shaman", "squire", "flagbearer", "barbarian", "wizard", "fairy", "witch", "ghost", "amazon", "leprechaun",
  "monk", "automaton", "ogre", "priest", "beast", "efreet", "catapult"] as const;
export const ROLES = ["king", ...RECRUITS, "skeleton", "berserker"] as const;
export type Role = typeof ROLES[number];
export type Follower = typeof RECRUITS[number];
export const recruitCount = (role: Follower) => role === "wolf" ? 2 : 1;
export type Side = "gold" | "red";
// All three values follow from public shifts of the front. Purchases stay private.
export type Mobilization = Record<Side, {
  columns: number;
  levy: number;
  deepestLoss: number;
}>;
export type Cell = { x: number; y: number };
export type Cadaver = Cell & { coin?: true; identity?: { side: Side; role: Role } };
export type Order = Cell | "withdraw";
export type Piece = Cell & { id: string; side: Side; role: Role; asleep?: true; possessed?: true };
export type LightningArc = { from: Cell; target: Piece };
export type Deployment = "survivor" | "reserve" | "recruit" | "raised" | "converted" | "revived";
export type Result =
  | { winner: Side; reason: "capture"; final: true }
  | { winner: Side; reason: "regicide" | "withdrawal" | "sea"; final: boolean }
  | { winner: null; reason: "draw"; final: true }
  | { winner: Side | null; reason: "stalemate"; final: true };
export type Action =
  | { kind: "hold" | "withdraw"; actor: Piece }
  | { kind: "wake"; actor: Piece; cause?: "polymorph" | "hit" }
  | { kind: "sleep"; actor: Piece; target: Piece }
  | { kind: "possess"; actor: Piece; target: Piece }
  | { kind: "eject"; actor: Piece; ghost: Piece & { source: Deployment }; banked: boolean }
  | { kind: "polymorph"; actor: Piece; ally: Piece; enemy: Piece }
  | { kind: "move"; actor: Piece; to: Cell }
  | { kind: "swap"; actor: Piece; ally: Piece }
  | { kind: "hit"; actor: Piece; target: Piece; lethal?: boolean; pushedTo?: Cell }
  | { kind: "heal" | "cast" | "equip"; actor: Piece; target: Piece; lethal?: boolean };
export type Event = Action
  | { kind: "launch"; actor: Piece; center: Cell }
  | { kind: "reload"; actor: Piece }
  | { kind: "impact"; center: Cell; offField: boolean; hits: { target: Piece; lethal: boolean }[] }
  | { kind: "kingFall"; actor: Piece }
  | { kind: "capture"; actor: Piece }
  | { kind: "loot"; actor: Piece; body: Cell }
  | { kind: "steal"; actor: Piece; king: Piece }
  | { kind: "raise"; actor: Piece; target: Piece }
  | { kind: "revive"; actor: Piece; target: Piece }
  | { kind: "devour"; actor: Piece; target: Cell }
  | { kind: "convert"; actor: Piece; target: Piece; zombie: Piece }
  | { kind: "transform"; actor: Piece; role: "berserker" }
  | { kind: "sweep"; actor: Piece; hits: { target: Piece; lethal: boolean }[] }
  | { kind: "blast"; actor: Piece; end: Cell; hits: { target: Piece; lethal: boolean }[] }
  | { kind: "lightning"; actor: Piece; hits: (LightningArc & { lethal: boolean })[] }
  | { kind: "shift"; gain: number; banked: Piece[]; lost: Piece[] };

// The same events reset the meter and open withdrawal for both Kings.
// Going back into reserve (including a banked Ghost) can repeat indefinitely.
export function breaksStalemate(event: Event): boolean {
  if ("hits" in event) return event.hits.length > 0;
  switch (event.kind) {
    case "hit":
    case "convert":
    case "capture":
    case "revive":
    case "raise":
    case "devour":
    case "loot":
      return true;
    default: return false;
  }
}

export const other = (side: Side) => side === "gold" ? "red" : "gold";
export const home = (side: Side, size: FieldSize) => side === "gold" ? 0 : size.width - 1;
export const atSea = (front: number, side: Side, settings: WarSettings) =>
  (side === "gold" ? -front : front) >= settings.coast;
export const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
export const inside = ({ x, y }: Cell, size: FieldSize) =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < size.width && y >= 0 && y < size.height;
export const square = ({ x, y }: Cell) => String.fromCharCode(65 + x) + (y + 1);
export const at = <T extends Cell>(units: readonly T[], cell: Cell) => units.find(u => same(u, cell));
// Allegiance changes during possession. Initiative, crowns and bodies still
// belong to the original army. Playback only needs the possession marker.
export const owner = (u: Piece & { possession?: unknown }) => u.possession || u.possessed ? other(u.side) : u.side;
export const king = <T extends Piece>(units: readonly T[], side: Side) =>
  units.find(u => u.role === "king" && owner(u) === side);
export const automaticKing = (u: Piece) => !!u.asleep;
export const steps = (a: Cell, b: Cell) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
export const friendlyHalf = (cell: Cell, side: Side, size: FieldSize) =>
  side === "gold" ? cell.x < size.width / 2 : cell.x >= size.width / 2;

export const shatters = (piece: Pick<Piece, "role">) =>
  piece.role === "skeleton" || piece.role === "automaton" || piece.role === "catapult";
export const leavesBody = (piece: Pick<Piece, "role">) =>
  !shatters(piece) && piece.role !== "ghost" && piece.role !== "fairy";

// Pillars are terrain. They keep their place in the world even outside the viewport.
export function pillarsAfter(pillars: Cell[], event: Event): Cell[] {
  if (event.kind !== "shift") return pillars;
  return pillars.map(({ x, y }) => ({ x: x - event.gain, y }));
}

// The queue holds landing squares in launch order. A shift moves the ground
// under the shot. Two boulders aimed at the same square still land separately.
export function bouldersAfter(boulders: Cell[], event: Event): Cell[] {
  if (event.kind === "launch") return [...boulders, event.center];
  if (event.kind === "impact") return boulders.slice(1);
  if (event.kind === "shift") return boulders.map(({ x, y }) => ({ x: x - event.gain, y }));
  return boulders;
}

// Each entry is one body, even off screen. Pieces that leave no cadaver
// leave any bodies already underneath them untouched.
export function fallenAfter(fallen: Cell[], event: Event): Cell[] {
  return cadaversAfter(fallen, event);
}

type CadaverUpdate = {
  identify: (piece: Piece) => Pick<Cadaver, "identity" | "coin">;
  revivedBody?: Cadaver;
};

export function cadaversAfter(fallen: Cadaver[], event: Event, update?: CadaverUpdate): Cadaver[] {
  const cadaver = (piece: Piece): Cadaver => ({ x: piece.x, y: piece.y, ...update?.identify(piece) });
  if ("hits" in event) {
    const bodies = event.hits.filter(h => h.lethal && leavesBody(h.target));
    return [...fallen, ...bodies.map(({ target }) => cadaver(target))];
  }
  if (event.kind === "hit" && event.lethal && leavesBody(event.target)) {
    return [...fallen, cadaver(event.target)];
  }
  if (event.kind === "loot") {
    const index = fallen.findIndex(body => body.coin && same(body, event.body));
    return fallen.map((body, i) => {
      if (i !== index) return body;
      const { coin, ...looted } = body;
      return looted;
    });
  }
  if (event.kind === "raise" || event.kind === "devour" || event.kind === "revive") {
    // Resurrection can pick a different body from a mixed stack. Public
    // playback sees only the square and the number of bodies on it.
    const index = update?.revivedBody
      ? fallen.indexOf(update.revivedBody)
      : fallen.findIndex(body => same(body, event.target));
    return fallen.filter((_, i) => i !== index);
  }
  if (event.kind === "shift") {
    const bodies = event.lost.filter(leavesBody).map(cadaver);
    return [...fallen, ...bodies].map(body => ({ ...body, x: body.x - event.gain }));
  }
  return fallen;
}

type Field = { units: readonly Piece[]; pillars: readonly Cell[]; settings: FieldSize };
type DeploymentBoard = Field & { mobilization: Mobilization };

export function inDeploymentZone({ settings, mobilization }: DeploymentBoard, side: Side, cell: Cell) {
  return inside(cell, settings) && Math.abs(cell.x - home(side, settings)) < mobilization[side].columns;
}

// Count only the visible part of the continent. Never fill the last free
// square with a follower while the king is waiting in reserve.
export function deploymentSpace(board: DeploymentBoard, side: Side) {
  const { units, pillars, settings, mobilization } = board;
  const onSide = (c: Cell) => inDeploymentZone(board, side, c);
  // A haunted pillar and its occupant use a single square.
  const emptyPillars = pillars.filter(p => onSide(p) && !at(units, p));
  const free = mobilization[side].columns * settings.height - units.filter(onSide).length - emptyPillars.length;
  return free - (king(units, side) ? 0 : 1);
}

// A Ghost can stand inside a pillar, but the King cannot take its place.
export function canMakeWay(unit: Piece, side: Side, pillars: readonly Cell[]) {
  return unit.side === side && unit.role !== "king" && unit.role !== "catapult" && !at(pillars, unit);
}

type Progress = { turn: number; inactiveTurns: number };
type CommandField = Field & Progress & { settings: WarSettings; front: number };

// Turns start at one. After the first reset the quiet streak always stays
// shorter than the number of completed turns, even after another long lull.
export function hasProgress({ turn, inactiveTurns }: Progress) {
  return inactiveTurns < turn - 1;
}

export function legal({ units, pillars, settings, front, turn, inactiveTurns }: CommandField, side: Side, order: Order): boolean {
  const k = king(units, side);
  if (!k || automaticKing(k)) return false;
  if (order === "withdraw") {
    return k.x === home(side, settings) && (hasProgress({ turn, inactiveTurns }) || atSea(front, side, settings));
  }
  if (!inside(order, settings) || steps(k, order) > 1) return false;
  const target = at(units, order);
  if (!target) return !at(pillars, order);
  return same(k, order) || target.side !== side || canMakeWay(target, side, pillars);
}
