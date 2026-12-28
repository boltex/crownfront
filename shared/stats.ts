import type { Role } from "./board.js";
import type { Pools } from "./protocol.js";

// Every tuple is in laceration, contusion, fire, electricity order.
// A role's damage is for one hit on one target. Rules choose who is hit
// and how often. Each unit gets its own mutable copies of starting HP.
type Profile = {
  readonly hp: Readonly<Pools>;
  readonly damage?: Readonly<Pools>;
  readonly reach?: number;  // Direct attack range, defaults to contact.
};

export const profiles: Readonly<Record<Role, Profile>> = {
  king:        { hp: [80, 80, 80, 80],     damage: [17, 17, 1, 1] },
  knight:      { hp: [170, 130, 100, 60],  damage: [25, 10, 1, 1] },
  mercenary:   { hp: [120, 120, 70, 60],   damage: [20, 15, 1, 1] },
  archer:      { hp: [100, 80, 80, 100],   damage: [10, 2, 1, 1], reach: 3 },
  elf:         { hp: [110, 90, 90, 120],   damage: [12, 2, 1, 1], reach: 3 },
  wolf:        { hp: [40, 60, 60, 60],     damage: [10, 6, 1, 1] },
  beast:       { hp: [100, 100, 100, 100], damage: [22, 6, 0, 0] },
  samurai:     { hp: [100, 100, 70, 60],   damage: [25, 1, 1, 1] },
  barbarian:   { hp: [120, 160, 80, 80],   damage: [18, 14, 1, 1] },
  berserker:   { hp: [140, 180, 180, 140], damage: [24, 18, 1, 1] },
  zombie:      { hp: [100, 100, 100, 100], damage: [16, 6, 3, 6] },
  healer:      { hp: [80, 50, 90, 100] },
  sorcerer:    { hp: [50, 70, 130, 130] },
  wizard:      { hp: [60, 90, 170, 170],   damage: [0, 0, 0, 20], reach: 2 },
  efreet:      { hp: [120, 110, 200, 120], damage: [0, 0, 20, 10] },
  catapult:    { hp: [40, 80, 40, 80] },
  fairy:       { hp: [210, 90, 90, 210] },
  witch:       { hp: [80, 100, 130, 170] },
  ghost:       { hp: [90, 90, 80, 320] },
  necromancer: { hp: [50, 50, 90, 90] },
  skeleton:    { hp: [60, 30, 60, 20],     damage: [10, 8, 1, 1] },
  ghoul:       { hp: [90, 90, 90, 90],     damage: [16, 8, 1, 1] },
  guard:       { hp: [210, 210, 70, 60],   damage: [20, 15, 1, 1] },
  pikemen:     { hp: [80, 90, 80, 90],     damage: [18, 4, 1, 1], reach: 2 },
  amazon:      { hp: [110, 60, 80, 100],   damage: [16, 4, 1, 1], reach: 2 },
  leprechaun:  { hp: [140, 100, 130, 50] },
  monk:        { hp: [130, 180, 130, 90],  damage: [3, 30, 0, 0] },
  automaton:   { hp: [180, 90, 180, 45],   damage: [12, 18, 0, 0] },
  ogre:        { hp: [130, 240, 160, 160], damage: [8, 22, 0, 0] },
  priest:      { hp: [70, 50, 120, 50] },
  shaman:      { hp: [200, 200, 200, 200] },
  squire:      { hp: [70, 60, 70, 50] },
  flagbearer:  { hp: [90, 90, 90, 90] },
};

// Ability ranges use board steps, including diagonals. Keep them separate
// from weapon reach, which also determines what a wounded Amazon avoids.
export const FLAGBEARER_RANGE = 3;
export const SORCERER_RANGE = 2;
export const NECROMANCER_RANGE = 2;
export const BEAST_POUNCE_STEPS = 2;

// Health thresholds stay fixed as healing fatigue lowers a unit's maxima.
export const retreatHP = {
  standard: [55, 55, 35, 35],
  priest: [35, 25, 60, 25],
  sorcerer: [25, 35, 65, 65],
  beast: 70,
} as const;

// Special attacks and support abilities use these values in addition to
// the profile above. Boulders deal only contusion, even after a field shift.
export const efreetSidearm: Readonly<Pools> = [12, 8, 0, 0];
export const catapult = { direct: 80, splash: 30, reload: 2 } as const;
export const healing: Readonly<Pools> = [16, 15, 10, 5];
export const HEALER_BONUS = 0.25;
export const shaman = { strength: 3, cost: 30, regenerate: 4, retreatBelow: 60, resumeAt: 90 } as const;
export const priest = { costFraction: 0.2, revivedHP: 10 } as const;
export const SQUIRE_ARMOUR = 20;
export const FED_GHOUL_HP = 108;
