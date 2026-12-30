import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Side } from "../shared/board.js";
import type { Battle } from "../shared/game.js";
import type { VisibleBattle } from "../shared/protocol.js";
import { REPLAY_VERSION, type Replay, type ReplayBoard, type ReplayInfo, type ReplayTurn } from "../shared/replay.js";
import type { WarSettings } from "../shared/settings.js";
import { visibleBattle } from "./player.js";

const gameVersion: string = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")).version;

// One archive per server, independent of expiring sessions and room rematches.
// Reads are detached. Neither its IDs nor its contents go into live messages.
export class ReplayArchive {
  private wars = new Map<string, { war: Replay; key: string }>();

  get ids() { return [...this.wars.keys()]; }

  get(id: string) { return structuredClone(this.wars.get(id)?.war); }

  // A file contains its recording ID. Keep download access independent of
  // that ID, the room code and the credentials that restore a player's seat.
  key(id: string) { return this.wars.get(id)?.key; }

  download(key: string) {
    for (const entry of this.wars.values()) {
      if (entry.key === key) return JSON.stringify(entry.war);
    }
  }

  save(war: Replay) {
    this.wars.set(war.id, { war, key: randomUUID() });
    if (this.wars.size > 64) this.wars.delete(this.wars.keys().next().value!);
  }

  remove(id: string) { this.wars.delete(id); }
}

function checkpoint(view: VisibleBattle): ReplayBoard {
  const { round, turn, front, first, inactiveTurns, mobilization, coins, units, reserve, fallen, pillars, boulders } = view;
  return { round, turn, front, first, inactiveTurns, mobilization, coins, units, reserve, fallen, pillars, boulders };
}

// Record only resolved turns, never polling, deployment edits or orders.
// The server's spectator projection also applies to debug Practice sessions.
export class WarRecorder {
  private readonly startedAt = new Date().toISOString();
  private readonly turns: ReplayTurn[] = [];
  private completedId?: string;

  constructor(private settings: WarSettings, private info: ReplayInfo, private archive = new ReplayArchive()) {
    this.settings = structuredClone(settings);
    this.info = structuredClone(info);
  }

  get replay() { return this.completedId ? this.archive.get(this.completedId) : undefined; }
  get replayKey() { return this.completedId ? this.archive.key(this.completedId) : undefined; }

  // Return the same starting position for live multiplayer playback. The
  // previous turn's events don't belong on either copy of this board.
  record(before: Battle, after: Battle): VisibleBattle {
    const start = visibleBattle(before, false);
    const turn: ReplayTurn = { start: checkpoint(start), events: after.events };
    const result = after.result;
    if (result && !result.final) {
      turn.withdrawal = { board: checkpoint(visibleBattle(after, false)), result };
    }
    this.turns.push(structuredClone(turn));
    if (result?.final) {
      this.finish({ board: checkpoint(visibleBattle(after, false)), result: { ...result, final: true } });
    }
    return { ...start, events: [] };
  }

  // Practice can undo even a final turn. Drop the abandoned ending before
  // recording the replacement branch, without touching earlier battles.
  rewind() {
    if (this.completedId) this.archive.remove(this.completedId);
    this.completedId = undefined;
    this.turns.pop();
  }

  forfeit(battle: Battle, winner: Side, deploying: boolean) {
    this.finish({
      board: checkpoint(visibleBattle(battle, deploying)),
      result: { winner, reason: "forfeit", final: true },
      ...(deploying && { duringDeployment: true }),
    });
  }

  private finish(end: Replay["end"]) {
    this.completedId = randomUUID();
    this.archive.save({
      ...this.info, formatVersion: REPLAY_VERSION, gameVersion, id: this.completedId,
      startedAt: this.startedAt, finishedAt: new Date().toISOString(), settings: this.settings,
      turns: this.turns.slice(), end: structuredClone(end),
    });
  }
}
