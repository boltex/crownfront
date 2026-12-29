import type { Cell, Side } from "./board.js";

export type FieldSize = Readonly<{ width: number; height: number }>;
export const stalemateLimit = ({ width, height }: FieldSize) => Math.max(12, width + 2, height + 2);
type Purses = Readonly<Record<Side, number>>;

// These rules belong to one war, including every deployment and rewind.
// Zero seconds means the player decides when to finish that phase.
export type WarSettings = FieldSize & Readonly<{
  coast: number;
  obstacles: number;
  startingCoins: Purses;
  income: Purses;
  deploySeconds: number;
  orderSeconds: number;
  actionMs: number;
}>;

export const DEFAULT_SETTINGS: WarSettings = {
  width: 10, height: 7, coast: 5, obstacles: 2,
  startingCoins: { gold: 12, red: 12 }, income: { gold: 0, red: 0 },
  deploySeconds: 45, orderSeconds: 5, actionMs: 400,
};

export const limits = {
  width: { min: 6, max: 24, step: 2 },
  height: { min: 5, max: 16, step: 1 },
  coast: { min: 0, max: 64, step: 1 },
  obstacles: { min: 0, max: 20, step: 1 },
  startingCoins: { min: 0, max: 100, step: 1 },
  income: { min: 0, max: 10, step: 1 },
};
export const timing = {
  deploySeconds: [15, 30, 45, 60, 90, 0],
  orderSeconds: [0, 2, 3, 5, 8, 10, 15],
  actionMs: [100, 200, 300, 400, 500, 600, 700, 800],
};

function inRange(value: unknown, range: { min: number; max: number; step: number }) {
  return typeof value === "number" && Number.isInteger(value) &&
    value >= range.min && value <= range.max && (value - range.min) % range.step === 0;
}

function purses(value: unknown, range: typeof limits.income): value is Purses {
  return !!value && typeof value === "object" && Object.keys(value).length === 2 &&
    "gold" in value && "red" in value && inRange(value.gold, range) && inRange(value.red, range);
}

export function isWarSettings(value: unknown): value is WarSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const s = value as Record<string, unknown>;
  return Object.keys(s).length === Object.keys(DEFAULT_SETTINGS).length &&
    inRange(s.width, limits.width) && inRange(s.height, limits.height) &&
    inRange(s.coast, limits.coast) && inRange(s.obstacles, limits.obstacles) &&
    purses(s.startingCoins, limits.startingCoins) && purses(s.income, limits.income) &&
    typeof s.deploySeconds === "number" && timing.deploySeconds.includes(s.deploySeconds) &&
    typeof s.orderSeconds === "number" && timing.orderSeconds.includes(s.orderSeconds) &&
    typeof s.actionMs === "number" && timing.actionMs.includes(s.actionMs);
}

export function fieldCells({ width, height }: FieldSize): Cell[] {
  return Array.from({ length: width * height }, (_, i) => ({ x: i % width, y: Math.floor(i / width) }));
}

// Start with the original C6 / H2 pair on a 10 × 7 field. Spread subsequent
// pairs apart, keeping the middle road open even on a crowded 6 × 5 field.
// A half-turn maps each pillar to its counterpart on the opposite side.
export function openingPillars(settings: WarSettings): Cell[] {
  const { width, height, obstacles } = settings;
  const left = fieldCells(settings).filter(c => c.x < width / 2 && Math.abs(c.y - (height - 1) / 2) >= 1);
  const pillars: Cell[] = [];
  let next = { x: Math.floor(width / 4), y: height - 2 };
  while (pillars.length < obstacles) {
    pillars.push(next);
    if (pillars.length < obstacles) pillars.push({ x: width - 1 - next.x, y: height - 1 - next.y });
    if (pillars.length === obstacles) break;
    let best = -1;
    for (const cell of left) {
      const gap = Math.min(...pillars.map(p => (p.x - cell.x) ** 2 + (p.y - cell.y) ** 2));
      if (gap > best) {
        best = gap;
        next = cell;
      }
    }
  }
  return pillars;
}
