import assert from "node:assert/strict";
import { test } from "node:test";
import { easy } from "../server/ai.js";
import { experiments, openings, withOpening } from "../server/openings.js";
import { deployOpponent, type Opponent } from "../server/opponent.js";
import { Practice } from "../server/practice.js";
import { smart } from "../server/smart.js";
import { at, FOLLOWER_COST, inDeploymentZone, king, legal, square } from "../shared/board.js";
import { nextBattle, opening, resolve } from "../shared/game.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { compareOpenings } from "../tools/arena/tournament.js";
import { playWar } from "../tools/arena/war.js";

function fixed(): never {
  throw new Error("A named opening should not consume random numbers");
}

test("every formation matches its squares, price and activation order in both seats", () => {
  assert.equal(new Set(openings.map(o => o.id)).size, openings.length);
  for (const o of [...openings, ...experiments]) {
    const b = opening();
    const opponent = withOpening(smart, o.id);
    assert.equal(opponent.order, smart.order);
    for (const side of ["gold", "red"] as const) {
      deployOpponent(b, side, opponent, fixed);
      const expected = [["king", o.king], ...o.purchases.flatMap(([role, ...cells]) => cells.map(c => [role, c]))];
      const team = b.units.filter(u => u.side === side).sort((a, c) => a.slot - c.slot);
      assert.deepEqual(team.map(u => [u.role, square(side === "gold" ? u : { x: 9 - u.x, y: 6 - u.y })]),
        expected, o.name);
      assert.equal(b.coins[side], DEFAULT_SETTINGS.startingCoins[side] - o.purchases.length * FOLLOWER_COST);
    }
    assert.equal(b.reserve.length, 0);
  }
});

test("custom fields respect pillars, smaller purses, paired Wolves and King space", () => {
  for (const width of [6, 8, 10, 24]) for (const height of [5, 8, 16]) {
    for (const coins of [0, 2, 100]) for (const o of [...openings, ...experiments]) {
      const b = opening({ ...DEFAULT_SETTINGS, width, height, obstacles: 19, startingCoins: { gold: coins, red: coins } });
      for (const side of ["red", "gold"] as const) {
        deployOpponent(b, side, withOpening(easy, o.id), fixed);
        assert.ok(king(b.units, side));
        const army = b.units.filter(u => u.side === side && u.role !== "king");
        const wolves = army.filter(u => u.role === "wolf").length;
        assert.equal(wolves % 2, 0);
        assert.equal(b.coins[side], coins - (army.length - wolves / 2) * FOLLOWER_COST);
        assert.ok(b.coins[side] >= 0);
      }
      assert.ok(b.units.every(u => inDeploymentZone(b, u.side, u) && !at(b.pillars, u)));
      assert.equal(new Set(b.units.map(square)).size, b.units.length);
      assert.equal(b.reserve.length, 0);
    }
  }
});

test("the King can crew both Catapults and the Sorcerers support separate Wizards", () => {
  const b = opening();
  deployOpponent(b, "gold", withOpening(easy, "battery"), fixed);
  deployOpponent(b, "red", withOpening(easy, "arcane"), fixed);
  const after = resolve(b, { gold: king(b.units, "gold")!, red: king(b.units, "red")! });
  assert.equal(after.events.filter(e => e.kind === "reload").length, 2);
  const targets = after.events.flatMap(e => e.kind === "cast" ? [e.target] : []);
  assert.deepEqual(targets.map(t => t.role), ["wizard", "wizard"]);
  assert.notEqual(targets[0]!.id, targets[1]!.id);
});

test("practice keeps the opening secret and normal deployment resumes in battle two", () => {
  const formation = withOpening(easy, "treasury");
  const game = new Practice(true, 0, fixed, DEFAULT_SETTINGS, formation);
  const view = game.view("", 0).battle;
  assert.ok(view.units.every(u => u.side === "gold"));
  assert.equal(view.coins.red, undefined);
  assert.equal(game.apply({ type: "deploy", version: 0 }, 0), 200);
  assert.equal(game.view("", 0).battle.coins.red, 6);

  const b = opening();
  for (const side of ["gold", "red"] as const) deployOpponent(b, side, formation, fixed);
  let battle = b;
  while (!battle.result && !legal(battle, "gold", "withdraw")) {
    battle = resolve(battle, { gold: king(battle.units, "gold")!, red: king(battle.units, "red")! });
  }
  const next = nextBattle(resolve(battle, { gold: "withdraw", red: king(battle.units, "red")! }));
  const normal = structuredClone(next);
  for (const side of ["gold", "red"] as const) {
    deployOpponent(next, side, formation, () => 0.4);
    deployOpponent(normal, side, easy, () => 0.4);
  }
  assert.deepEqual(next, normal);
});

test("mixed openings replay by seed without changing the other camp's deployment", () => {
  function deployed(id?: string) {
    const armies = { gold: [] as string[], red: [] as string[] };
    playWar({ seed: 42, opponents: { gold: withOpening(easy, id), red: easy }, maxTurns: 1,
      onDeployment(b) {
        for (const unit of b.units) armies[unit.side].push(unit.role + square(unit));
      } });
    return armies;
  }
  const mix = deployed("mix");
  assert.deepEqual(mix, deployed("mix"));
  assert.ok(openings.some(o => deployed(o.id).gold.join() === mix.gold.join()));
  assert.deepEqual(mix.red, deployed().red);
  assert.throws(() => withOpening(smart, "unknown"), /Unknown opening/);
});

test("comparison counts first battle victories separately from war wins in either seat", () => {
  // A King starting in B4 first needs to step or swap back to A4.
  const hold: Opponent = { ...easy, order: (b, side) => king(b.units, side)! };
  const retreat: Opponent = { ...easy, order(b, side) {
    const k = king(b.units, side)!;
    const x = side === "gold" ? 0 : b.settings.width - 1;
    return legal(b, side, "withdraw") ? "withdraw" : { x, y: k.y };
  } };
  const options = { seed: 1, maxTurns: 1 };
  const capped = compareOpenings(options, 1, { gold: hold, red: retreat });
  for (const row of capped) {
    assert.equal(row.completed, 0);
    assert.equal(row.firstWins, 0);
    assert.deepEqual(row.unfinished, { gold: [1], red: [1] });
  }
  const settings = { ...DEFAULT_SETTINGS, coast: 0 };
  const immediate = compareOpenings({ ...options, settings, maxTurns: 2 }, 2, { gold: retreat, red: hold });
  for (const row of immediate) {
    assert.equal(row.completed, 4);
    assert.equal(row.firstWins, 2);
    assert.equal(row.wins, 2);
    assert.equal(row.losses, 2);
  }
});
