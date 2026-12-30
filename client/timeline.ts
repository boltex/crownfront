import { bouldersAfter, breaksStalemate, fallenAfter, pillarsAfter } from "../shared/board.js";
import type { Replay, ReplayBoard } from "../shared/replay.js";
import { afterEvent } from "./playback.js";

// A turn has a frame for its opening position and one per completed event.
// Forfeits have their own final frame, even if the first turn never began.
export class ReplayTimeline {
  readonly starts: number[] = [];
  readonly battles: number[] = [];
  readonly last: number;

  constructor(readonly war: Replay) {
    let offset = 0;
    for (const turn of war.turns) {
      this.starts.push(offset);
      if (turn.start.turn === 1) this.battles.push(offset);
      offset += turn.events.length + 1;
    }
    if (war.end.result.reason === "forfeit") {
      if (war.end.board.round > this.battles.length) this.battles.push(offset);
      offset++;
    }
    this.last = offset - 1;
  }

  // Seek directly to the last checkpoint at or before this frame.
  locate(position: number) {
    let low = 0, high = this.starts.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (this.starts[mid]! <= position) low = mid + 1;
      else high = mid;
    }
    const index = low - 1;
    const turn = this.war.turns[index];
    const action = position - (this.starts[index] ?? 0);
    if (!turn || action > turn.events.length) return { index: this.starts.length, turn: undefined, action: 0 };
    return { index, turn, action };
  }

  // The last action of an ordinary turn and the next turn's opening show
  // the same board. Skip that duplicate when stepping between actions.
  step(position: number, direction: -1 | 1) {
    const { turn, action, index } = this.locate(position);
    let next = position + direction;
    if (turn && direction === 1 && action === turn.events.length && !turn.withdrawal && this.war.turns[index + 1]) next++;
    if (turn && direction === -1 && action === 0 && turn.start.turn > 1) next--;
    return Math.max(0, Math.min(next, this.last));
  }

  frame(position: number): ReplayBoard {
    const { index, turn, action } = this.locate(position);
    const { turns, end } = this.war;
    if (!turn) return end.board;
    if (action === turn.events.length) return turn.withdrawal?.board ?? turns[index + 1]?.start ?? end.board;
    let board = turn.start;
    for (let i = 0; i < action; i++) {
      const event = turn.events[i]!;
      // A shift can reveal previously invisible terrain before a subsequent
      // promotion. Restore the ground now, but apply unit changes in order.
      const shifted = event.kind === "shift" ? turn.withdrawal?.board : undefined;
      board = {
        ...board, units: afterEvent(board.units, event),
        front: shifted?.front ?? board.front,
        reserve: shifted?.reserve ?? board.reserve,
        fallen: shifted?.fallen ?? fallenAfter(board.fallen, event),
        pillars: shifted?.pillars ?? pillarsAfter(board.pillars, event),
        boulders: shifted?.boulders ?? bouldersAfter(board.boulders, event),
        inactiveTurns: breaksStalemate(event) ? 0 : board.inactiveTurns,
      };
    }
    return board;
  }
}
