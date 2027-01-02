import { automaticKing, king, type Follower, type Order, type Side } from "../shared/board.js";
import { deployKing, nextBattle, opening, resolve, type Battle } from "../shared/game.js";
import { eventDuration, type MatchPhase, type PlayerMatchView, type PublicMatchView, type RatingChanges, type VisibleBattle } from "../shared/protocol.js";
import { DEFAULT_SETTINGS, isWarSettings, type WarSettings } from "../shared/settings.js";
import { editDeployment, readKingOrder, record, visibleBattle } from "./player.js";
import { WarRecorder, type ReplayArchive } from "./replay.js";
import type { Outcome, Tracking, WarRecord } from "./results.js";

export const RESULT_MS = 2000;
const sides = ["gold", "red"] as const;

function seat() {
  return { sequence: 0, locked: false, queued: null as Order | null };
}

// One authoritative war. The host supplies monotonic time and binds each
// connection to a seat. Neither the clock nor the seat comes from a command.
export class Match {
  private battle: Battle;
  private seats = { gold: seat(), red: seat() };
  private phase: MatchPhase = "deployment";
  private phaseId = 0;
  private deadline: number | null = null;
  private playbackFrom?: VisibleBattle;
  private forfeit?: { winner: Side; deploying: boolean };
  private readonly recorder: WarRecorder;
  private readonly war?: WarRecord;
  private changes?: RatingChanges;

  constructor(settings: WarSettings = DEFAULT_SETTINGS, private now = 0,
      room = { name: "Multiplayer", gold: "Gold", red: "Red" }, archive?: ReplayArchive, readers?: ReadonlySet<string>,
      private tracking?: Tracking) {
    if (!isWarSettings(settings) || !Number.isFinite(now)) throw new Error("Invalid match settings or time");
    this.battle = opening(structuredClone(settings));
    this.war = tracking?.store.begin(settings, tracking.ranked);
    this.recorder = new WarRecorder(settings, {
      mode: "multiplayer", name: room.name, players: { gold: { name: room.gold }, red: { name: room.red } },
    }, archive, readers);
    this.enter("deployment", now, settings.deploySeconds * 1000);
  }

  get replay() { return this.recorder.replay; }
  get ratingChanges() { return this.phase === "finished" ? this.changes : undefined; }

  // The room scheduler only needs the current phase and its next wake-up time.
  get timing() {
    return { phaseId: this.phaseId, deadline: this.deadline, finished: this.phase === "finished", decided: !!this.battle.result?.final || !!this.forfeit };
  }

  // Network departures never change the engine's victory rules or expose
  // a formation that was still private when a player left.
  awardForfeit(winner: Side, reason: "concession" | "disconnect" = "concession") {
    if (this.timing.decided) return;
    this.forfeit = { winner, deploying: this.phase === "deployment" };
    this.settle({ winner, reason });
    this.recorder.forfeit(this.battle, winner, this.forfeit.deploying);
    this.enter("finished", this.now, 0);
  }

  // Settle at the decision, before playback or a rematch can dispose of the
  // room. An unfinished war has no row. Replays can be unavailable or evicted.
  private settle(result: Outcome) {
    if (!this.war || !this.tracking || this.tracking.hasPlayer?.() === false) return;
    try {
      const saved = this.tracking.store.finish(this.war, result, this.battle.round, this.battle.front);
      if (saved) this.changes = saved.ratings;
    } catch (error) {
      // A storage error must not take down other live wars or credit one side.
      console.error("Could not persist war", this.war.id, error);
    }
  }

  // The public view is also the spectator snapshot. No command counters,
  // lock status or draft orders cross from one seat to the other.
  view(): PublicMatchView;
  view(side: Side): PlayerMatchView;
  view(side?: Side): PublicMatchView | PlayerMatchView {
    const snapshot: PublicMatchView = {
      phase: this.phase, phaseId: this.phaseId, deadline: this.deadline,
      battle: visibleBattle(this.battle, this.phase === "deployment" || !!this.forfeit?.deploying, side),
      ...(this.playbackFrom && { playbackFrom: this.playbackFrom }),
    };
    if (this.phase === "finished") snapshot.replayKey = this.recorder.replayKey;
    if (this.forfeit) snapshot.battle.result = { winner: this.forfeit.winner, reason: "forfeit", final: true };
    // In-memory callers must not acquire references to the live board or order.
    return structuredClone(side ? { ...snapshot, playerSide: side, ...this.seats[side] } : snapshot);
  }

  // Close expired phases before accepting input, including at the exact deadline.
  // A delayed timer must not extend the next window or restart playback.
  advanceTo(now: number) {
    if (!Number.isFinite(now) || now < this.now) throw new RangeError("Match time must be monotonic");
    this.now = now;
    while (this.deadline !== null && this.deadline <= now) this.closePhase(this.deadline);
  }

  apply(side: Side | "spectator", input: unknown, now = this.now): number {
    if (side !== "gold" && side !== "red") return 403;
    this.advanceTo(now);
    if (!record(input)) return 400;
    const seat = this.seats[side];
    if (input.phaseId !== this.phaseId || input.sequence !== seat.sequence || seat.locked) return 409;
    if (this.phase === "deployment") {
      if (input.type === "deploy" && !("army" in input)) seat.locked = true;
      else if (!editDeployment(this.battle, side, input)) return 400;
      else if (input.type === "buy" && this.war) {
        // editDeployment has checked the offer and deducted the price.
        this.war.stats.purchase(side, input.role as Follower);
      }
    } else if (this.phase === "orders" && input.type === "order") {
      const order = readKingOrder(this.battle, side, input);
      if (!order) return 400;
      seat.queued = order;
      seat.locked = input.confirm === true;
    } else {
      return 400;
    }
    seat.sequence++;
    if (this.seats.gold.locked && this.seats.red.locked) this.closePhase(now);
    return 200;
  }

  private enter(phase: MatchPhase, at: number, duration: number) {
    this.phase = phase;
    this.phaseId++;
    this.deadline = duration ? at + duration : null;
    this.seats = { gold: seat(), red: seat() };
    this.playbackFrom = undefined;
  }

  private openOrders(at: number) {
    this.enter("orders", at, this.battle.settings.orderSeconds * 1000);
    for (const side of sides) {
      this.seats[side].locked = automaticKing(king(this.battle.units, side)!);
    }
    // Two sleeping Kings need no input. Resolve once, then wait for playback.
    if (this.seats.gold.locked && this.seats.red.locked) this.play(at);
  }

  private play(at: number) {
    const start = this.battle;
    const order = (side: Side) => this.seats[side].queued ?? king(start.units, side)!;
    this.battle = resolve(start, { gold: order("gold"), red: order("red") });
    const { events, settings, result } = this.battle;
    this.war?.stats.turn(events);
    if (result?.final && result.reason !== "withdrawal") this.settle({ winner: result.winner, reason: result.reason });
    const duration = events.reduce((ms, event) => ms + eventDuration(event, false, settings.actionMs), 0);
    this.enter("playback", at, duration);
    this.playbackFrom = this.recorder.record(start, this.battle);
  }

  private closePhase(at: number) {
    switch (this.phase) {
      case "deployment":
        for (const side of sides) deployKing(this.battle, side);
        this.openOrders(at);
        break;
      case "orders":
        this.play(at);
        break;
      case "playback":
        if (this.battle.result) this.enter("result", at, RESULT_MS);
        else this.openOrders(at);
        break;
      case "result":
        if (this.battle.result!.final) {
          this.enter("finished", at, 0);
        } else {
          this.battle = nextBattle(this.battle);
          this.enter("deployment", at, this.battle.settings.deploySeconds * 1000);
        }
        break;
    }
  }
}
