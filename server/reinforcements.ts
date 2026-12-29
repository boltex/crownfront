import { at, atSea, FOLLOWER_COST, home, inside, king, other, recruitCount, steps } from "../shared/board.js";
import type { Cell, Follower, Role, Side } from "../shared/board.js";
import { createUnit } from "../shared/deployment.js";
import { buy, deployKing, freeCells, place, resolve, wounded } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import { boulderDamage, canFight } from "../shared/rules.js";
import { catapult, profiles } from "../shared/stats.js";
import { traits } from "../shared/traits.js";
import { easy } from "./ai.js";
import { evaluate } from "./evaluation.js";
import { forecast } from "./forecast.js";
import type { Opponent } from "./opponent.js";

// These are purchase priorities, not fixed formations. The visible battlefield
// supplies the first choices and each returning piece saves a purchase.
const plans: Follower[][] = [
  ["samurai", "monk", "beast", "amazon", "ogre", "efreet", "wolf"],
  ["elf", "wizard", "sorcerer", "pikemen", "archer", "knight", "healer"],
  ["catapult", "guard", "amazon", "priest", "elf", "squire", "monk"],
];

function budget(b: Battle, side: Side, allies: Unit[], enemies: Unit[]) {
  const purse = Math.floor(b.coins[side] / FOLLOWER_COST);
  if (atSea(b.front, side, b.settings)) return purse;
  const defending = b.mobilization[side].columns > 1;
  const lead = side === "gold" ? b.front : -b.front;
  const fighters = allies.filter(canFight).length;
  const deficit = enemies.filter(canFight).length - fighters;
  // Try to field at least two fighters and match the visible opposition.
  // A retreat opens room for a counterattack. An army ahead can bank more.
  const fraction = defending ? 0.75 : lead > 0 ? 0.35 : 0.5;
  return Math.min(purse, Math.max(2 - fighters, deficit, Math.round(purse * fraction)));
}

function priorities(allies: Unit[], enemies: Unit[], bodies: Cell[]) {
  const wanted: Follower[] = [];
  if (enemies.filter(u => traits.conductive(u.role)).length >= 2) wanted.push("wizard");
  if (bodies.length) wanted.push("necromancer");
  if (enemies.some(u => u.role === "catapult")) wanted.push("beast");
  if (enemies.some(u => u.role === "wizard" || u.role === "fairy" || u.role === "ghost")) wanted.push("monk");
  if (allies.some(u => traits.healable(u.role) && wounded(u))) wanted.push("healer");
  return wanted.filter(role => !allies.some(u => u.role === role));
}

function layout(b: Battle, side: Side, plan: Follower[]) {
  const enemies = b.units.filter(u => u.side !== side);
  const allies = b.units.filter(u => u.side === side);
  const bodies = b.fallen.filter(c => inside(c, b.settings) && !at(b.units, c) && !at(b.pillars, c));
  const middle = (b.settings.height - 1) / 2;
  const rear = home(side, b.settings);
  const enemyGuns = enemies.some(u => u.role === "catapult");
  const free = freeCells(b, side);
  if (side === "red") free.reverse();
  let cells = free.map(cell => {
    const damage = b.boulders.reduce((n, center) => n + boulderDamage(center, cell), 0);
    const depth = Math.abs(cell.x - rear);
    const range = Math.min(...enemies.map(u => steps(u, cell)), b.settings.width);
    const threats = enemies.filter(u => !u.asleep && profiles[u.role].damage &&
      steps(u, cell) <= (profiles[u.role].reach ?? 1)).length;
    return { cell, damage, depth, range, threats };
  });

  function score(role: Role, { cell, damage, depth, range, threats }: typeof cells[number]) {
    const adjacent = allies.filter(u => steps(u, cell) === 1);
    const central = Math.abs(cell.y - middle);
    const safety = -damage * 10 - threats * 14;
    if (role === "king") return safety - depth * 7 - central + Math.min(range, 4) * 2;
    if (role === "catapult") {
      const crew = adjacent.some(u => !u.asleep && traits.canCrewCatapult(u.role));
      return crew ? safety - depth * 5 - central : -Infinity;
    }

    let value = safety - central - (enemyGuns ? adjacent.length * 6 : 0);
    if (traits.canCrewCatapult(role) && adjacent.some(u => u.role === "catapult")) value += 16;
    if (role === "necromancer" && bodies.length) {
      return value - 10 * Math.min(...bodies.map(c => steps(c, cell)));
    }
    if (role === "sorcerer" || role === "squire" || role === "healer" || role === "priest") {
      const partner = adjacent.some(u => {
        if (role === "squire") return traits.equippable(u.role);
        if (role === "sorcerer") return traits.accelerable(u.role) && canFight(u);
        if (role === "priest") return traits.revivable(u.role);
        return traits.healable(u.role) && wounded(u);
      });
      return value + (partner ? 36 : 0) + adjacent.length * 4 + depth;
    }
    const reach = profiles[role].reach ?? 1;
    // Screens and sweepers can stand in contact. Bowmen need room to fire.
    if (reach === 1) value += threats * (role === "samurai" ? 22 : 10);
    return value + depth * 3 - Math.abs(range - reach) * 9;
  }

  function assign(u: Unit) {
    let best = -Infinity;
    let index = -1;
    cells.forEach((option, i) => {
      const value = score(u.role, option);
      if (value > best) { best = value; index = i; }
    });
    if (index < 0) return false;
    const spot = cells.splice(index, 1)[0];
    if (!spot || !place(b, side, u.id, spot.cell)) throw new Error("Invalid reinforcement placement");
    allies.push(u);
    return true;
  }

  const returning = b.reserve.filter(u => u.side === side);
  const monarch = king(returning, side);
  if (monarch) assign(monarch);
  // Followers cannot dodge before impact. Keep direct hits empty, even if
  // this means banking a veteran for another battle.
  cells = cells.filter(option => option.damage < catapult.direct);
  const followers = returning.filter(u => u !== monarch);
  const wanted = priorities(allies, enemies, bodies);
  // Returning followers act in this placement order, after fixed survivors.
  const priority = (u: Unit) => {
    if (u.role === "catapult") return -1; // Position its crew first.
    return wanted.some(r => r === u.role) ? 2 : Number(canFight(u));
  };
  followers.sort((a, c) => priority(c) - priority(a));
  for (const u of followers) {
    if (!cells.length) return;
    assign(u);
  }

  // A new recruit may be able to operate a returning siege engine.
  const idle = b.reserve.filter(u => u.side === side && u.role === "catapult");
  const counters = priorities(allies, enemies, bodies);
  const limit = budget(b, side, allies, enemies);
  for (let i = 0; i < limit && cells.length; i++) {
    const preferred = counters[i] ?? plan[(i - counters.length) % plan.length]!;
    const fits = recruitCount(preferred) <= cells.length &&
      (preferred !== "catapult" || cells.some(c => Number.isFinite(score(preferred, c))));
    const role = fits ? preferred : "knight";
    const start = b.reserve.length;
    if (!buy(b, side, role)) break;
    for (const recruit of b.reserve.slice(start)) assign(recruit);
    while (idle.length && assign(idle[0]!)) idle.shift();
  }
}

// Judge short skirmishes on copies of the public position. Assume a missing
// enemy King returns at home and both Kings hold. Never inspect the opponent's
// new purchases or guess a budget from their private deployment.
export function reinforce(b: Battle, side: Side, random: () => number) {
  // Without a purchase there is only one layout to consider.
  if (!freeCells(b, side).length) return;
  if (b.coins[side] < FOLLOWER_COST) {
    layout(b, side, plans[0]!);
    return;
  }
  const visible = forecast(b, side, []);
  const enemy = other(side);
  let bestScore = -Infinity;
  let best = plans[0]!;
  for (const plan of plans) {
    let trial = structuredClone(visible);
    layout(trial, side, plan);
    if (!king(trial.units, enemy)) {
      trial.reserve.push(createUnit(enemy, "king", 0, trial.round));
      deployKing(trial, enemy);
    }
    for (let i = 0; i < 2 && !trial.result; i++) {
      trial = resolve(trial, { gold: king(trial.units, "gold")!, red: king(trial.units, "red")! });
    }
    const score = evaluate(trial, side) + random() * 0.01;
    if (score > bestScore) { bestScore = score; best = plan; }
  }
  layout(b, side, best);
}

export function withReinforcements(opponent: Opponent, policy?: string): Opponent {
  if (policy === undefined) return opponent;
  if (policy !== "random" && policy !== "smart") throw new Error("Choose random or smart reinforcements");
  return { ...opponent, name: opponent.name + " / " + policy + " reinforcements",
    reinforce: policy === "smart" ? reinforce : easy.deploy };
}
