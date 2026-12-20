import { friendlyHalf, inside, king, legal, ROLES, square } from "../shared/board.js";
import type { Order, Role } from "../shared/board.js";
import { nextBattle, opening, opponent, resolve, restore } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import { WINDOW_MS } from "../shared/protocol.js";
import type { View, VisibleUnit } from "../shared/protocol.js";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readOrder(value: unknown): Order | null {
  if (value === "withdraw") return value;
  if (!record(value) || typeof value.x !== "number" || typeof value.y !== "number") return null;
  return { x: value.x, y: value.y };
}

function place(current: Unit[], placements: unknown): Unit[] | null {
  const units = structuredClone(current);
  const own = units.filter(u => u.side === "gold");
  if (!Array.isArray(placements) || placements.length !== own.length) return null;
  for (const u of own) {
    const p: unknown = placements.find(p => record(p) && p.id === u.id);
    if (!record(p) || !ROLES.includes(p.role as Role) || typeof p.x !== "number" || typeof p.y !== "number") return null;
    if (u.source === "survivor") {
      if (u.x !== p.x || u.y !== p.y || p.role !== u.role) return null;
      continue;
    }
    if (u.role !== p.role) {
      if (u.source !== "recruit" || u.role === "king" || p.role === "king") return null;
      u.role = p.role as Role;
      restore(u);
    }
    u.x = p.x;
    u.y = p.y;
    if (!inside(u) || !friendlyHalf(u, "gold")) return null;
  }
  if (own.filter(u => u.role === "healer").length > 1 || new Set(units.map(square)).size !== units.length) return null;
  return units;
}

export class Practice {
  private battle = opening();
  private version = 0;
  private deploying = true;
  private history: Battle[] = [];
  private deadline: number | null = null;
  private queued: Order | null = null;
  private awaitingPlayback = false;
  private readonly debug: boolean;

  constructor(debug = false) {
    this.debug = debug;
  }

  private play(order: Order) {
    this.history.push(this.battle);
    if (this.history.length > 100) this.history.shift();
    this.battle = resolve(this.battle, { gold: order, red: opponent(this.battle) });
    this.version++;
    this.queued = null;
    this.awaitingPlayback = this.deadline !== null && !this.battle.result;
    this.deadline = null;
  }

  // In local practice the next five seconds begin on playback acknowledgement.
  // A background tab can miss one order, never an unseen series of turns.
  private expire(now: number) {
    if (this.deadline !== null && now >= this.deadline) {
      this.play(this.queued ?? king(this.battle.units, "gold")!);
    }
  }

  view(id: string, now: number): View {
    this.expire(now);
    const visible = (u: Unit): VisibleUnit => {
      const { id, side, role, x, y, source } = u;
      const unit: VisibleUnit = { id, side, role, x, y, source };
      if (this.debug) unit.debug = { hp: [...u.hp], max: [...u.max] };
      return unit;
    };
    return {
      id, version: this.version, deploying: this.deploying, canRewind: this.history.length > 0,
      remaining: this.deadline === null ? null : this.deadline - now,
      awaitingPlayback: this.awaitingPlayback, queued: this.queued,
      battle: { ...this.battle, units: this.battle.units.map(visible), reserve: this.battle.reserve.map(visible) },
    };
  }

  apply(input: unknown, now: number): number {
    this.expire(now);
    if (!record(input)) return 400;
    if (input.version !== this.version) return 409;
    switch (input.type) {
      case "deploy": {
        if (!this.deploying || typeof input.timed !== "boolean") return 400;
        const units = place(this.battle.units, input.army);
        if (!units) return 400;
        this.battle = { ...this.battle, units };
        this.deploying = false;
        this.deadline = input.timed ? now + WINDOW_MS : null;
        break;
      }
      case "order": {
        const order = readOrder(input.order);
        if (this.deploying || this.battle.result || this.awaitingPlayback || !order ||
            !legal(this.battle.units, "gold", order)) return 400;
        if (this.deadline === null) {
          this.play(order);
          return 200;
        }
        this.queued = order;
        break;
      }
      case "ready":
        if (!this.awaitingPlayback) return 400;
        this.awaitingPlayback = false;
        this.deadline = now + WINDOW_MS;
        break;
      case "rewind": {
        const previous = this.history.pop();
        if (!previous) return 400;
        this.battle = previous;
        this.queued = null;
        this.awaitingPlayback = false;
        this.deadline = null;
        break;
      }
      case "next":
        if (!this.battle.result || this.battle.result.final) return 400;
        this.history = [];
        this.battle = nextBattle(this.battle);
        this.deploying = true;
        break;
      default: return 400;
    }
    this.version++;
    return 200;
  }
}
