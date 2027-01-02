import type { Side } from "../shared/board.js";

export const initialRating = 1200;
export const provisionalWars = 5;
const k = 32;

// Compute one integer transfer from the two pre-war ratings. Rounding the
// two changes separately can create a point when a transfer is exactly x.5.
export function eloChange(gold: number, red: number, winner: Side | null) {
  const score = winner === null ? 0.5 : winner === "gold" ? 1 : 0;
  const expected = 1 / (1 + 10 ** ((red - gold) / 400));
  const delta = Math.round(k * (score - expected));
  return { gold: delta || 0, red: -delta || 0 };
}
