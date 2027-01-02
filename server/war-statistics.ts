import { FOLLOWER_COST, owner, recruitCount, type Event, type Follower, type Side } from "../shared/board.js";

function totals() {
  return {
    recruits: {} as Partial<Record<Follower, number>>, coinsSpent: 0,
    kingsFallen: 0, kingsRevived: 0, possessions: 0, coinsStolen: 0, coinsLooted: 0,
    advances: 0, greatestAdvance: 0,
  };
}

// Count successful purchases separately from events. A wolf pair is one
// purchase and two recruits. Moving a piece or raising a Skeleton costs zero.
export class WarStatistics {
  readonly sides = { gold: totals(), red: totals() };
  turns = 0;

  purchase(side: Side, role: Follower) {
    const stats = this.sides[side];
    stats.coinsSpent += FOLLOWER_COST;
    stats.recruits[role] = (stats.recruits[role] ?? 0) + recruitCount(role);
  }

  // Keep bounded totals only, independent of replay size and retention.
  turn(events: readonly Event[]) {
    this.turns++;
    for (const event of events) {
      switch (event.kind) {
        case "kingFall": this.sides[owner(event.actor)].kingsFallen++; break;
        case "revive":
          if (event.target.role === "king") this.sides[event.actor.side].kingsRevived++;
          break;
        case "possess": this.sides[event.actor.side].possessions++; break;
        case "steal": this.sides[event.actor.side].coinsStolen++; break;
        case "loot": this.sides[event.actor.side].coinsLooted++; break;
        case "shift": {
          const stats = this.sides[event.gain > 0 ? "gold" : "red"];
          stats.advances++;
          stats.greatestAdvance = Math.max(stats.greatestAdvance, Math.abs(event.gain));
          break;
        }
      }
    }
  }
}
