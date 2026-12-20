import { inside, king, legal } from "../shared/board.js";
import type { Order } from "../shared/board.js";
import { buy, deployKing, nextBattle, opening, opponent, place, prepareOpponent, resolve } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import { DEPLOY_MS, WINDOW_MS } from "../shared/protocol.js";
import type { View, VisibleUnit } from "../shared/protocol.js";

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
  private placementEnds: number | null;
  private timed = false;
  private history: Battle[] = [];
  private deadline: number | null = null;
  private queued: Order | null = null;
  private awaitingPlayback = false;
  private readonly debug: boolean;

  constructor(debug = false, now = 0) {
    this.debug = debug;
    this.placementEnds = now + DEPLOY_MS;
    prepareOpponent(this.battle);
  }

  private begin(now: number) {
    deployKing(this.battle, "gold");
    this.placementEnds = null;
    this.deadline = this.timed ? now + WINDOW_MS : null;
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
    if (this.placementEnds !== null && now >= this.placementEnds) {
      this.begin(now);
      this.version++;
    }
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
      id, version: this.version, deploying: this.placementEnds !== null, timed: this.timed,
      placementRemaining: this.placementEnds === null ? null : this.placementEnds - now,
      canRewind: this.history.length > 0,
      remaining: this.deadline === null ? null : this.deadline - now,
      awaitingPlayback: this.awaitingPlayback, queued: this.queued,
      battle: { ...this.battle, coins: { ...this.battle.coins },
        fallen: this.battle.fallen.filter(inside), pillars: this.battle.pillars.filter(inside),
        units: this.battle.units.map(visible), reserve: this.battle.reserve.map(visible) },
    };
  }

  apply(input: unknown, now: number): number {
    this.expire(now);
    if (!record(input)) return 400;
    if (input.version !== this.version) return 409;
    switch (input.type) {
      case "buy":
        if (this.placementEnds === null || !buy(this.battle, "gold", input.role)) return 400;
        break;
      case "place": {
        if (this.placementEnds === null || typeof input.id !== "string") return 400;
        const to = readOrder(input.to);
        if (to === "withdraw" || (!to && input.to !== null) || !place(this.battle, "gold", input.id, to)) return 400;
        break;
      }
      case "timer":
        if (this.placementEnds === null || typeof input.timed !== "boolean") return 400;
        this.timed = input.timed;
        break;
      case "deploy":
        if (this.placementEnds === null || "army" in input) return 400;
        this.begin(now);
        break;
      case "order": {
        const order = readOrder(input.order);
        if (this.placementEnds !== null || this.battle.result || this.awaitingPlayback || !order ||
            !legal(this.battle.units, "gold", order, this.battle.pillars)) return 400;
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
        this.timed = false;
        this.queued = null;
        this.awaitingPlayback = false;
        this.deadline = null;
        break;
      }
      case "next":
        if (!this.battle.result || this.battle.result.final) return 400;
        this.history = [];
        this.battle = nextBattle(this.battle);
        prepareOpponent(this.battle);
        this.placementEnds = now + DEPLOY_MS;
        break;
      default: return 400;
    }
    this.version++;
    return 200;
  }
}
