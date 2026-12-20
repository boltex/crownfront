// Public board vocabulary. Combat rules and health stay on the server.
export const WIDTH = 10;
export const HEIGHT = 7;
export const COAST = 16;
export const STARTING_COINS = 10;
export const FOLLOWER_COST = 1;
export const RECRUITS = ["knight", "archer", "healer", "sorcerer", "necromancer"] as const;
export const ROLES = ["king", ...RECRUITS, "skeleton"] as const;
export type Role = typeof ROLES[number];
export type Follower = typeof RECRUITS[number];
export type Side = "gold" | "red";
export type Cell = { x: number; y: number };
export type Order = Cell | "withdraw";
export type Piece = Cell & { id: string; side: Side; role: Role };
export type Deployment = "survivor" | "reserve" | "recruit" | "raised";
export type Result = { winner: Side; reason: "regicide" | "withdrawal" | "sea"; final: boolean };
export type Action =
  | { kind: "hold" | "withdraw"; actor: Piece }
  | { kind: "move"; actor: Piece; to: Cell }
  | { kind: "hit" | "heal" | "cast"; actor: Piece; target: Piece; lethal?: boolean };
export type Event = Action
  | { kind: "raise"; actor: Piece; target: Piece }
  | { kind: "shift"; gain: number; banked: Piece[]; lost: Piece[] };

export const other = (side: Side) => side === "gold" ? "red" : "gold";
export const home = (side: Side) => side === "gold" ? 0 : WIDTH - 1;
export const atSea = (front: number, side: Side) => (side === "gold" ? -front : front) >= COAST;
export const same = (a: Cell, b: Cell) => a.x === b.x && a.y === b.y;
export const inside = ({ x, y }: Cell) =>
  Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < WIDTH && y >= 0 && y < HEIGHT;
export const square = ({ x, y }: Cell) => String.fromCharCode(65 + x) + (y + 1);
export const at = <T extends Cell>(units: T[], cell: Cell) => units.find(u => same(u, cell));
export const king = <T extends Piece>(units: T[], side: Side) => units.find(u => u.side === side && u.role === "king");
export const steps = (a: Cell, b: Cell) => Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y));
export const friendlyHalf = (cell: Cell, side: Side) => side === "gold" ? cell.x < WIDTH / 2 : cell.x >= WIDTH / 2;

export const shatters = (piece: Piece) => piece.role === "skeleton";

// Each entry is one body, even off screen. A shattered skeleton leaves any
// bodies that were already underneath it untouched.
export function fallenAfter(fallen: Cell[], event: Event): Cell[] {
  if (event.kind === "hit" && event.lethal && !shatters(event.target)) {
    const { x, y } = event.target;
    return [...fallen, { x, y }];
  }
  if (event.kind === "raise") {
    const index = fallen.findIndex(body => same(body, event.target));
    return fallen.filter((_, i) => i !== index);
  }
  if (event.kind === "shift") {
    const bodies = event.lost.filter(u => !shatters(u));
    return [...fallen, ...bodies].map(({ x, y }) => ({ x: x - event.gain, y }));
  }
  return fallen;
}

export function legal(units: Piece[], side: Side, order: Order): boolean {
  const k = king(units, side);
  if (!k) return false;
  if (order === "withdraw") return k.x === home(side);
  return inside(order) && steps(k, order) <= 1 && (same(k, order) || at(units, order)?.side !== side);
}
