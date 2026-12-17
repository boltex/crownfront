import { king, legal, opening, opponent, resolve, ROLES, validFormation } from "../shared/game.js";
import type { Battle, Order } from "../shared/game.js";
import { WINDOW_MS } from "../shared/protocol.js";
import type { View } from "../shared/protocol.js";

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function readOrder(value: unknown): Order | null {
  if (value === "withdraw") return value;
  if (!record(value) || typeof value.x !== "number" || typeof value.y !== "number") return null;
  return { x: value.x, y: value.y };
}

export class Practice {
  private battle = opening();
  private version = 0;
  private deploying = true;
  private history: Battle[] = [];
  private deadline: number | null = null;
  private queued: Order | null = null;

  private play(order: Order) {
    this.history.push(this.battle);
    this.battle = resolve(this.battle, { gold: order, red: opponent(this.battle) });
    this.version++;
    this.queued = null;
    if (this.battle.result) this.deadline = null;
  }

  // A sleeping browser can catch up from the same sequence of fixed deadlines.
  // A battle always stops on a result or the turn cap, so this loop is bounded.
  private catchUp(now: number) {
    while (this.deadline !== null && now >= this.deadline) {
      this.deadline += WINDOW_MS;
      this.play(this.queued ?? king(this.battle.units, "gold")!);
    }
  }

  view(id: string, now: number): View {
    this.catchUp(now);
    return {
      id, version: this.version, battle: this.battle, deploying: this.deploying,
      canRewind: this.history.length > 0, queued: this.queued,
      remaining: this.deadline === null ? null : this.deadline - now,
    };
  }

  apply(input: unknown, now: number): number {
    this.catchUp(now);
    if (!record(input)) return 400;
    if (input.version !== this.version) return 409;
    switch (input.type) {
      case "deploy": {
        const placements = input.army;
        if (!this.deploying || !Array.isArray(placements) || placements.length !== 5 ||
            typeof input.timed !== "boolean") return 400;
        const units = structuredClone(this.battle.units);
        for (const [i, u] of units.filter(u => u.side === "gold").entries()) {
          const p: unknown = placements[i];
          if (!record(p) || typeof p.role !== "string" || !Object.hasOwn(ROLES, p.role) ||
              typeof p.x !== "number" || typeof p.y !== "number") return 400;
          u.role = p.role as keyof typeof ROLES;
          u.hp = ROLES[u.role].hp;
          u.x = p.x;
          u.y = p.y;
        }
        if (!validFormation(units)) return 400;
        this.battle = { ...this.battle, units };
        this.deploying = false;
        this.deadline = input.timed ? now + WINDOW_MS : null;
        break;
      }
      case "order": {
        const order = readOrder(input.order);
        if (this.deploying || this.battle.result || !order || !legal(this.battle.units, "gold", order)) return 400;
        if (this.deadline === null) {
          this.play(order);
          return 200;
        }
        this.queued = order;
        break;
      }
      case "rewind": {
        const previous = this.history.pop();
        if (!previous) return 400;
        this.battle = previous;
        this.queued = null;
        this.deadline = null;
        break;
      }
      case "next":
        if (!this.battle.result || this.battle.result.final) return 400;
        this.history = [];
        this.battle = opening(this.battle.front, this.battle.round + 1);
        this.deploying = true;
        break;
      default: return 400;
    }
    this.version++;
    return 200;
  }
}
