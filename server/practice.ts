import { automaticKing, king, other } from "../shared/board.js";
import type { Order, Side } from "../shared/board.js";
import { deployKing, nextBattle, opening, resolve } from "../shared/game.js";
import { easy } from "./ai.js";
import { withOpening } from "./openings.js";
import { smart } from "./smart.js";
import { deployOpponent } from "./opponent.js";
import type { Opponent } from "./opponent.js";
import type { Battle } from "../shared/game.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import type { WarSettings } from "../shared/settings.js";
import type { Difficulty, View } from "../shared/protocol.js";
import { editDeployment, readKingOrder, record, visibleBattle } from "./player.js";
import { WarRecorder, type ReplayArchive } from "./replay.js";

// Mix draws at deployment, so each war gets its own private opening.
const opponents = { easy, hard: withOpening(smart, "mix") };

export class Practice {
  private battle: Battle;
  private version = 0;
  private placementEnds: number | null;
  private history: Battle[] = [];
  private deadline: number | null = null;
  private timed = false;
  private queued: Order | null = null;
  private awaitingPlayback = false;
  private readonly debug: boolean;
  private readonly opponent: Opponent;
  private readonly difficulty: Difficulty;
  private readonly recorder: WarRecorder;

  constructor(debug = false, now = 0, private readonly random = Math.random, settings: WarSettings = DEFAULT_SETTINGS,
    opponent: keyof typeof opponents | Opponent = "easy", private readonly playerSide: Side = "gold", archive?: ReplayArchive,
    owner?: string) {
    this.debug = debug;
    this.opponent = typeof opponent === "string" ? opponents[opponent] : opponent;
    this.difficulty = typeof opponent === "string" ? opponent : "custom";
    const human = { name: "Player" };
    const computer = { name: this.opponent.name, difficulty: this.difficulty };
    this.recorder = new WarRecorder(settings, {
      mode: "practice", name: "Practice",
      players: playerSide === "gold" ? { gold: human, red: computer } : { gold: computer, red: human },
    }, archive, owner ? new Set([owner]) : undefined);
    this.battle = opening(settings);
    this.placementEnds = this.deploy(now);
  }

  get replay() { return this.recorder.replay; }

  private deploy(now: number) {
    deployOpponent(this.battle, other(this.playerSide), this.opponent, this.random);
    const seconds = this.battle.settings.deploySeconds;
    return seconds ? now + seconds * 1000 : Infinity;
  }

  private begin(now: number) {
    deployKing(this.battle, this.playerSide);
    this.placementEnds = null;
    const seconds = this.battle.settings.orderSeconds;
    this.timed = seconds > 0;
    this.deadline = this.timed && !automaticKing(king(this.battle.units, this.playerSide)!) ? now + seconds * 1000 : null;
  }

  private play(order: Order) {
    const start = this.battle;
    this.history.push(start);
    if (this.history.length > 100) this.history.shift();
    const reply = this.opponent.order(this.battle, other(this.playerSide), this.random, this.history.map(b => b.events));
    this.battle = resolve(start, this.playerSide === "gold" ? { gold: order, red: reply } : { gold: reply, red: order });
    this.recorder.record(start, this.battle);
    this.version++;
    this.queued = null;
    // A forced turn needs no order window. Resume the full clock after
    // control returns, including when multiple forced turns ran in a row.
    this.awaitingPlayback = this.timed && !this.battle.result && !automaticKing(king(this.battle.units, this.playerSide)!);
    this.deadline = null;
  }

  // In local practice the next order window begins on playback acknowledgement.
  // A background tab can miss one order, never an unseen series of turns.
  private expire(now: number) {
    if (this.placementEnds !== null && now >= this.placementEnds) {
      this.begin(now);
      this.version++;
    }
    if (this.deadline !== null && now >= this.deadline) {
      this.play(this.queued ?? king(this.battle.units, this.playerSide)!);
    }
  }

  view(id: string, now: number): View {
    this.expire(now);
    const deploying = this.placementEnds !== null;
    const replayKey = this.recorder.replayKey;
    return {
      ...(replayKey && { replayKey }),
      id, version: this.version, deploying, playerSide: this.playerSide, difficulty: this.difficulty,
      placementRemaining: this.placementEnds === null || this.placementEnds === Infinity ? null : this.placementEnds - now,
      canRewind: this.history.length > 0,
      remaining: this.deadline === null ? null : this.deadline - now,
      awaitingPlayback: this.awaitingPlayback, queued: this.queued,
      battle: visibleBattle(this.battle, deploying, this.playerSide, this.debug),
    };
  }

  apply(input: unknown, now: number): number {
    this.expire(now);
    if (!record(input)) return 400;
    if (input.version !== this.version) return 409;
    switch (input.type) {
      case "buy":
      case "place":
        if (this.placementEnds === null || !editDeployment(this.battle, this.playerSide, input)) return 400;
        break;
      case "deploy":
        if (this.placementEnds === null || "army" in input) return 400;
        this.begin(now);
        break;
      case "order": {
        if (this.placementEnds !== null || this.battle.result || this.awaitingPlayback) return 400;
        const order = readKingOrder(this.battle, this.playerSide, input);
        if (!order) return 400;
        // An explicit confirmation carries the latest choice, even if the
        // player changed direction immediately before pressing Enter.
        if (input.confirm === true) {
          this.play(order);
          return 200;
        }
        this.queued = order;
        break;
      }
      case "advance": {
        // Acknowledge the forced turn separately so playback can pause or rewind.
        const k = king(this.battle.units, this.playerSide);
        if (this.placementEnds !== null || this.battle.result || this.awaitingPlayback ||
            !k || !automaticKing(k)) return 400;
        this.play({ x: k.x, y: k.y });
        return 200;
      }
      case "ready":
        if (!this.awaitingPlayback) return 400;
        this.awaitingPlayback = false;
        this.deadline = now + this.battle.settings.orderSeconds * 1000;
        break;
      case "rewind": {
        const previous = this.history.pop();
        if (!previous) return 400;
        this.recorder.rewind();
        this.battle = previous;
        this.queued = null;
        this.timed = false;
        this.awaitingPlayback = false;
        this.deadline = null;
        break;
      }
      case "next":
        if (!this.battle.result || this.battle.result.final) return 400;
        this.history = [];
        this.battle = nextBattle(this.battle);
        this.placementEnds = this.deploy(now);
        break;
      default: return 400;
    }
    this.version++;
    return 200;
  }
}
