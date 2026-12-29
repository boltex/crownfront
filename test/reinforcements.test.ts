import assert from "node:assert/strict";
import { test } from "node:test";
import { easy } from "../server/ai.js";
import { withOpening } from "../server/openings.js";
import { deployOpponent } from "../server/opponent.js";
import { withReinforcements } from "../server/reinforcements.js";
import { smart } from "../server/smart.js";
import { home, inDeploymentZone, king, steps } from "../shared/board.js";
import type { Follower, Side } from "../shared/board.js";
import { createUnit } from "../shared/deployment.js";
import { buy, opening, place } from "../shared/game.js";
import type { Battle } from "../shared/game.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { playWar } from "../tools/arena/war.js";

const random = () => 0.25;

function regroup(coins = 1) {
  const b = opening({ ...DEFAULT_SETTINGS, obstacles: 0, startingCoins: { gold: coins, red: coins } });
  b.round = 2;
  b.mobilization.gold.columns = 3;
  b.mobilization.red.columns = 1;
  b.front = -2;
  return b;
}

function survivor(b: Battle, side: Side, role: Follower, x: number, y: number) {
  const u = createUnit(side, role, b.units.length + 1, 1);
  u.source = "survivor";
  Object.assign(u, { x, y });
  b.units.push(u);
  return u;
}

test("reinforcement policy is independent of King orders and first deployment", () => {
  assert.throws(() => withReinforcements(easy, "typo"), /random or smart/);
  const mixed = withOpening(withReinforcements(easy, "smart"), "mix");
  assert.equal(mixed.order, easy.order);
  const a = opening(), b = opening();
  deployOpponent(a, "gold", mixed, random);
  deployOpponent(b, "gold", withOpening(easy, "mix"), random);
  assert.deepEqual(a, b);

  const later = regroup(6), other = structuredClone(later);
  deployOpponent(later, "gold", mixed, random);
  deployOpponent(other, "gold", smart, random);
  assert.deepEqual(later, other);
  const control = regroup(6), expected = structuredClone(control);
  deployOpponent(control, "red", withReinforcements(smart, "random"), random);
  deployOpponent(expected, "red", easy, random);
  assert.deepEqual(control, expected);
});

test("fixed survivors stay put and veterans get the remaining room before paid recruits", () => {
  const b = regroup(8);
  const fixed = survivor(b, "red", "guard", 9, 0);
  const original = structuredClone(fixed);
  b.pillars = [1, 2, 3, 4].map(y => ({ x: 9, y }));
  const veteran = createUnit("red", "elf", 2, 1);
  veteran.source = "reserve";
  b.reserve.push(veteran);
  deployOpponent(b, "red", smart, random);
  assert.deepEqual(b.units.find(u => u.id === fixed.id), original);
  assert.ok(b.units.some(u => u.id === veteran.id && u.slot === 2));
  assert.ok(king(b.units, "red"));
  assert.equal(b.units.length, 3);
  assert.ok(b.units.every(u => u.x === 9 && (u.y === 0 || u.y >= 5)));
  assert.equal(b.coins.red, 8);
});

test("both camps bank coins when ahead and spend their purse at the sea", () => {
  for (const side of ["gold", "red"] as const) {
    const ahead = regroup(6);
    ahead.front = side === "gold" ? 2 : -2;
    ahead.mobilization[side].columns = 1;
    const last = structuredClone(ahead);
    last.front = -Math.sign(ahead.front) * last.settings.coast;
    last.mobilization[side].columns = 4;
    deployOpponent(ahead, side, smart, random);
    deployOpponent(last, side, smart, random);
    assert.ok(ahead.coins[side] > 0 && ahead.coins[side] < 6);
    assert.equal(last.coins[side], 0);
    for (const b of [ahead, last]) {
      assert.ok(b.units.every(u => inDeploymentZone(b, side, u)));
      assert.equal(king(b.units, side)!.x, home(side, b.settings));
    }
  }
});

test("Smart reacts to visible conductors, enemy siege engines, bones and friendly wounds", () => {
  const metal = regroup(), siege = regroup(), bones = regroup(), wounded = regroup();
  survivor(metal, "red", "guard", 4, 1);
  survivor(metal, "red", "knight", 4, 2);
  survivor(siege, "red", "catapult", 6, 3);
  bones.fallen.push({ x: 3, y: 2 });
  survivor(wounded, "gold", "knight", 3, 3).hp[0]--;
  for (const [b, role] of [[metal, "wizard"], [siege, "beast"], [bones, "necromancer"],
    [wounded, "healer"]] as const) {
    deployOpponent(b, "gold", smart, random);
    assert.ok(b.units.some(u => u.side === "gold" && u.role === role), role);
  }
});

test("an incoming direct hit can leave a square vacant even when reserves are waiting", () => {
  const b = regroup(3);
  b.pillars = [0, 1, 2, 4, 5].map(y => ({ x: 9, y }));
  b.boulders = [{ x: 9, y: 3 }];
  const veteran = createUnit("red", "monk", 1, 1);
  b.reserve.push(veteran);
  deployOpponent(b, "red", smart, random);
  assert.equal(king(b.units, "red")!.y, 6);
  assert.equal(b.units.length, 1);
  assert.ok(b.reserve.some(u => u.id === veteran.id));
  assert.equal(b.coins.red, 3);
});

test("a returning Catapult waits for a crew and can use a new recruit", () => {
  const b = regroup(0);
  assert.ok(place(b, "red", king(b.reserve, "red")!.id, { x: 9, y: 3 }));
  const k = king(b.units, "red")!;
  k.source = "survivor";
  k.x = 5;
  b.reserve.push(createUnit("red", "catapult", 1, 1));
  const funded = structuredClone(b);
  funded.coins.red = 1;
  deployOpponent(b, "red", smart, random);
  assert.ok(b.reserve.some(u => u.role === "catapult"));
  deployOpponent(funded, "red", smart, random);
  const gun = funded.units.find(u => u.role === "catapult")!;
  assert.ok(gun);
  assert.ok(funded.units.some(u => steps(u, gun) === 1));
});

test("private deployments, enemy injuries, armour and cadaver identities cannot change the plan", () => {
  const b = regroup(8);
  survivor(b, "red", "knight", 4, 2);
  b.fallen.push({ x: 4, y: 3 });
  const changed = structuredClone(b);
  changed.units[0]!.hp.fill(1);
  changed.units[0]!.armour = [5, 5];
  changed.fallen[0]!.identity = { side: "red", role: "monk" };
  changed.fallen[0]!.coin = true;
  assert.ok(place(changed, "red", buy(changed, "red", "catapult")!.id, { x: 9, y: 1 }));
  buy(changed, "red", "ghost");
  const unseen = structuredClone(changed);
  function camp(b: Battle, side: Side) {
    return { units: b.units.filter(u => u.side === side), reserve: b.reserve.filter(u => u.side === side),
      coins: b.coins[side] };
  }
  for (const position of [b, changed]) deployOpponent(position, "gold", smart, random);
  assert.deepEqual(camp(b, "gold"), camp(changed, "gold"));
  assert.deepEqual(camp(changed, "red"), camp(unseen, "red"));
  assert.deepEqual(changed.fallen, unseen.fallen);
});

test("seeded reinforcement choices repeat across an entire war", () => {
  const opponent = withReinforcements(easy, "smart");
  function run() {
    const deployments: Battle[] = [];
    const report = playWar({ seed: 299, opponents: { gold: opponent, red: opponent },
      onDeployment: b => deployments.push(structuredClone(b)) });
    assert.ok(report.result && report.rounds > 1);
    return { deployments, report };
  }
  assert.deepEqual(run(), run());
});
