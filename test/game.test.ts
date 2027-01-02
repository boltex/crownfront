import { test } from "node:test";
import assert from "node:assert/strict";
import { afterEvent, describe } from "../client/playback.js";
import { DEFAULT_SETTINGS, stalemateLimit } from "../shared/settings.js";
import { automaticKing, bouldersAfter, deploymentSpace, fallenAfter, hasProgress, inside, king, legal, other, pillarsAfter, ROLES, square } from "../shared/board.js";
import type { Cell, Role, Side } from "../shared/board.js";
import { aiOrder, deployAI } from "../server/ai.js";
import { advance, buy, deployKing, initiative, nextBattle, opening, place,
  resolve, restore, wounded } from "../shared/game.js";
import type { Battle, Unit } from "../shared/game.js";
import type { VisibleUnit } from "../shared/protocol.js";
import { canFight, rules } from "../shared/rules.js";
import { retreat } from "../shared/tactics.js";
import { catapult, FED_GHOUL_HP, healing, HEALER_BONUS, priest as revival,
  profiles, retreatHP, shaman as shamanStats, SQUIRE_ARMOUR } from "../shared/stats.js";
import { afterHits, afterProgress, damage } from "./fixtures.js";

const { width: WIDTH, coast: COAST } = DEFAULT_SETTINGS;
const freshSuit = (): [number, number] => [SQUIRE_ARMOUR, SQUIRE_ARMOUR];

function unit(side: Side, role: Role, x: number, y: number, slot = role === "king" ? 0 : 1): Unit {
  const u: Unit = { side, role, slot, x, y, id: side + slot, source: "recruit",
    hp: [0,0,0,0], max: [0,0,0,0] };
  restore(u);
  return u;
}

function position(...units: Unit[]): Battle {
  return { ...opening(), units, reserve: [], pillars: [] };
}

function formation(random = () => 0) {
  const b = opening();
  deployAI(b, "red", random);
  place(b, "gold", king(b.reserve, "gold")!.id, { x: 1, y: 3 });
  for (const [role, x, y] of [["knight",3,2], ["sorcerer",2,2], ["archer",2,1], ["healer",2,4]] as const) {
    place(b, "gold", buy(b, "gold", role)!.id, { x, y });
  }
  return b;
}

function hold(b: Battle) {
  return { gold: king(b.units, "gold")!, red: king(b.units, "red")! };
}

function flank(...units: Unit[]) {
  return position(unit("gold", "king", 0, 0), unit("red", "king", 9, 6), ...units);
}

function actorIds(b: Battle) {
  return b.events.flatMap(e => "actor" in e ? [e.actor.id] : []);
}

function visible({ id, side, role, source, x, y, asleep, possession }: Unit): VisibleUnit {
  return { id, side, role, source, x, y, ...(asleep && { asleep }), ...(possession && { possessed: true }) };
}

const publicCell = ({ x, y }: Cell): Cell => ({ x, y });

test("every role starts alive and every listed attack can deal damage", () => {
  for (const role of ROLES) {
    const { hp, damage } = profiles[role];
    assert.ok(hp.every(v => Number.isInteger(v) && v > 0), role);
    if (damage) {
      assert.ok(damage.every(v => Number.isInteger(v) && v >= 0), role);
      assert.ok(damage.some(v => v > 0), role);
    }
  }
});

test("fresh followers with allies and targets never retreat on their first action", () => {
  for (const role of ROLES) {
    if (role === "king") continue;
    // At the home edge a retreat would immediately become a withdrawal.
    // Give support pieces an escort without making the Knight or Elf a pair.
    const actor = unit("gold", role, 0, 3);
    const field = flank(actor, unit("gold", "guard", 1, 2, 2), unit("red", "knight", 3, 3));
    assert.notEqual(rules[role](actor, field).kind, "withdraw", role);
  }
});

test("a king can hold, step or swap only within one square", () => {
  const u = formation();
  assert.ok(legal(u, "gold", { x: 1, y: 3 }));
  assert.ok(legal(u, "gold", { x: 0, y: 2 }));
  assert.ok(legal(u, "gold", { x: 2, y: 4 }));
  assert.ok(!legal(u, "gold", { x: 3, y: 3 }));
  assert.ok(!legal(u, "gold", { x: 1.5, y: 3 }));
  assert.ok(!legal(u, "gold", "withdraw"));
});

test("a king can escape a full ring of supporters in any direction, with both pieces in one replay event", () => {
  const b = position(unit("gold", "king", 1, 3), unit("red", "king", 9, 3));
  for (let x = 0; x <= 2; x++) for (let y = 2; y <= 4; y++) {
    if (x !== 1 || y !== 3) b.units.push(unit("gold", b.units.length % 2 ? "healer" : "shaman", x, y, b.units.length - 1));
  }
  for (const ally of b.units.slice(2)) {
    const n = resolve(b, { ...hold(b), gold: publicCell(ally) });
    const swap = n.events[0]!;
    assert.equal(swap.kind, "swap");
    assert.equal(swap.ally.id, ally.id);
    assert.match(describe(swap), /traded places/);
    const frame = afterEvent(b.units.map(visible), swap);
    assert.equal(square(king(frame, "gold")!), square(ally));
    assert.equal(square(frame.find(u => u.id === ally.id)!), "B4");
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
    assert.deepEqual(actorIds(n), initiative(b).map(u => u.id));
    assert.ok(!legal(n, "gold", "withdraw")); // A swap alone is quiet.
    assert.equal(legal(afterProgress(n), "gold", "withdraw"), ally.x === 0);
  }
});

test("the second king hits the ally who made way, and that ally fights from the king's old square", () => {
  const knight = unit("gold", "knight", 2, 2);
  const b = position(unit("gold", "king", 3, 3), unit("red", "king", 4, 3), knight);
  const n = resolve(b, { gold: publicCell(knight), red: { x: 3, y: 3 } });
  assert.deepEqual(n.events.map(e => e.kind), ["swap", "hit", "hit"]);
  assert.deepEqual(n.units.find(u => u.id === knight.id)!.hp, afterHits(knight.hp, "king"));
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "knight"));
  assert.deepEqual(king(n.units, "gold")!.hp, profiles.king.hp);
});

test("an allied Catapult or Ghost in a pillar blocks a swap, but an enemy Catapult can be struck", () => {
  const engine = unit("gold", "catapult", 1, 0);
  const ghost = unit("gold", "ghost", 1, 1, 2);
  const b = flank(engine, ghost);
  assert.ok(legal(b, "gold", ghost));
  b.pillars = [publicCell(ghost)];
  for (const ally of [engine, ghost]) {
    assert.ok(!legal(b, "gold", ally));
    assert.throws(() => resolve(b, { ...hold(b), gold: publicCell(ally) }), /Illegal order/);
  }
  engine.side = "red";
  assert.equal(resolve(b, { ...hold(b), gold: publicCell(engine) }).events[0]!.kind, "hit");
});

test("a swap can promote a Barbarian before its slot without waking it", () => {
  const ally = unit("gold", "barbarian", 8, 2);
  ally.asleep = true;
  const b = position(unit("gold", "king", 9, 3), unit("red", "king", 6, 5), ally);
  const n = resolve(b, { ...hold(b), gold: publicCell(ally) });
  assert.deepEqual(n.events.map(e => e.kind), ["swap", "transform", "hold", "wake"]);
  assert.equal(n.units.find(u => u.id === ally.id)!.role, "berserker");
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("repeated royal swaps inside a support formation draw the war on the twelfth quiet turn", () => {
  let b = flank(unit("gold", "healer", 1, 0), unit("gold", "shaman", 1, 1, 2),
    unit("red", "healer", 8, 6), unit("red", "shaman", 8, 5, 2));
  for (let turn = 1; turn <= 12; turn++) {
    assert.equal(b.result, undefined);
    const ally = b.units.find(u => u.side === "gold" && u.role === "healer")!;
    b = resolve(b, { ...hold(b), gold: publicCell(ally) });
    assert.equal(b.inactiveTurns, turn);
    assert.equal(b.events.filter(e => e.kind === "swap").length, 1);
  }
  assert.deepEqual(b.result, { winner: null, reason: "stalemate", final: true });
  assert.throws(() => nextBattle(b));
});

test("stalemate uses net territory even after a counterattack or a return to the starting line", () => {
  for (const [front, winner] of [[2, "gold"], [1, null], [0, "red"]] as const) {
    const start = afterProgress(flank());
    start.front = front;
    const battle = nextBattle(resolve(start, { ...hold(start), gold: "withdraw" }));
    assert.equal(battle.front, front - 1);
    deployKing(battle, "gold");
    deployKing(battle, "red");
    let b = battle;
    for (let i = 0; i < stalemateLimit(b.settings); i++) b = resolve(b, hold(b));
    assert.deepEqual(b.result, { winner, reason: "stalemate", final: true });
  }
});

test("sleep and two Leprechauns trading the same coin cannot keep a war going forever", () => {
  let b = flank(unit("red", "fairy", 1, 1, 2), unit("red", "leprechaun", 0, 1),
    unit("gold", "leprechaun", 8, 6));
  b.coins = { gold: 1, red: 1 };
  let slept = false;
  for (let turn = 1; turn <= 12; turn++) {
    b = resolve(b, hold(b));
    assert.equal(b.events.filter(e => e.kind === "steal").length, 2);
    slept ||= b.events.some(e => e.kind === "wake");
    assert.equal(b.inactiveTurns, turn);
  }
  assert.ok(slept);
  assert.equal(b.result?.reason, "stalemate");
});

test("the last follower can avert a stalemate, and the next quiet turn starts a fresh count", () => {
  const b = position(unit("gold", "king", 0, 0), unit("red", "king", 8, 6), unit("gold", "knight", 7, 6));
  b.inactiveTurns = stalemateLimit(b.settings) - 1;
  b.turn = b.inactiveTurns + 1;
  assert.equal(hasProgress(b), false);
  assert.ok(!legal(b, "gold", "withdraw"));
  const n = resolve(b, hold(b));
  assert.equal(n.events.at(-1)!.kind, "hit");
  assert.equal(n.result, undefined);
  assert.equal(n.inactiveTurns, 0);
  assert.equal(hasProgress(n), true);
  assert.ok(legal(n, "gold", "withdraw"));
  const quiet = resolve(n, { ...hold(n), red: { x: 9, y: 6 } });
  assert.equal(quiet.inactiveTurns, 1);
  assert.equal(hasProgress(quiet), true);
  for (const side of ["gold", "red"] as const) assert.ok(legal(quiet, side, "withdraw"));
  const end = resolve(quiet, { ...hold(quiet), gold: "withdraw" });
  assert.equal(end.inactiveTurns, 2);
  const next = nextBattle(end);
  assert.equal(hasProgress(next), false);
  for (const side of ["gold", "red"] as const) deployKing(next, side);
  for (const side of ["gold", "red"] as const) assert.ok(!legal(next, side, "withdraw"));
});

test("cadaver actions reset inactivity and open withdrawal for both Kings without combat", () => {
  for (const [role, action] of [["priest", "revive"], ["ghoul", "devour"],
    ["necromancer", "raise"], ["leprechaun", "loot"]] as const) {
    const actor = unit("gold", role, 0, 2);
    if (role === "ghoul") actor.hp[0] = 1;
    const b = flank(actor);
    b.fallen = [{ x: 1, y: 2, coin: true, identity: { side: "gold", role: "knight" } }];
    b.inactiveTurns = stalemateLimit(b.settings) - 1;
    b.turn = b.inactiveTurns + 1;
    const next = resolve(b, hold(b));
    assert.equal(next.events.at(-1)!.kind, action);
    assert.equal(next.inactiveTurns, 0);
    assert.ok(legal(next, "gold", "withdraw") && legal(next, "red", "withdraw"));
    assert.equal(next.result, undefined);
  }
});

test("two Witches returning to reserve cannot start a cycle of royal withdrawals", () => {
  let b = flank(unit("gold", "witch", 0, 1), unit("red", "witch", 9, 5));
  const limit = stalemateLimit(b.settings);
  for (let turn = 1; turn <= limit; turn++) {
    for (const side of ["gold", "red"] as const) {
      assert.ok(!legal(b, side, "withdraw"));
      assert.throws(() => resolve(b, { ...hold(b), [side]: "withdraw" }), /Illegal order/);
    }
    b = resolve(b, hold(b));
    if (turn === 1) assert.deepEqual(b.events.map(e => e.kind), ["hold", "hold", "withdraw", "withdraw"]);
    assert.equal(b.inactiveTurns, turn);
    if (turn < limit) assert.equal(b.result, undefined);
  }
  assert.deepEqual(b.result, { winner: null, reason: "stalemate", final: true });
});

test("a missed boulder, healing and a bonus activation count as one quiet turn, a splash hit resets it", () => {
  const b = flank(unit("gold", "sorcerer", 1, 0), unit("gold", "healer", 1, 1, 2));
  king(b.units, "gold")!.hp[0]--;
  b.boulders = [{ x: 5, y: 3 }];
  b.inactiveTurns = 4;
  b.turn = 5;
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "impact", "cast", "heal", "hold"]);
  assert.equal(n.inactiveTurns, 5);
  n.boulders = [{ x: 8, y: 6 }];
  assert.ok(!legal(n, "red", "withdraw"));
  const hit = resolve(n, hold(n));
  assert.equal(hit.inactiveTurns, 0);
  assert.ok(legal(hit, "red", "withdraw"));
});

test("kings first, stable slots alternate, surplus pieces finish, then the lead flips", () => {
  const b = flank(unit("gold", "knight", 1, 1, 2), unit("gold", "archer", 2, 2), unit("red", "knight", 8, 5));
  const before = structuredClone(b);
  const n = resolve(b, hold(b));
  assert.deepEqual(actorIds(n), ["gold0", "red0", "gold1", "red1", "gold2"]);
  assert.deepEqual(initiative(n).map(u => u.id), ["red0", "gold0", "red1", "gold1", "gold2"]);
  assert.deepEqual(b, before);
  assert.deepEqual(resolve({ ...b, units: b.units.toReversed() }, hold(b)).events, n.events);
});

test("the second king strikes the first arrival on an initially empty contested cell", () => {
  const b = position(unit("gold", "king", 3, 3), unit("red", "king", 5, 3));
  const to = { x: 4, y: 3 };
  for (const first of ["gold", "red"] as const) {
    const next = resolve({ ...b, first }, { gold: to, red: to });
    assert.deepEqual(next.events.map(e => e.kind), ["move", "hit"]);
    assert.equal(king(next.units, first)?.x, 4);
    assert.deepEqual(king(next.units, first)?.hp, afterHits(profiles.king.hp, "king"));
  }
});

test("a strike at a vacated square becomes a step", () => {
  const b = position(unit("gold", "king", 4, 3), unit("red", "king", 5, 3));
  const n = resolve(b, { gold: { x: 3, y: 3 }, red: { x: 4, y: 3 } });
  assert.deepEqual(n.events.map(e => e.kind), ["move", "move"]);
  assert.equal(king(n.units, "red")?.x, 4);
});

test("on each channel a king survives at one HP and dies immediately at zero", () => {
  for (const i of [0,1,2,3] as const) {
    const b = position(unit("gold", "king", 4, 3), unit("red", "king", 5, 3));
    const red = king(b.units, "red")!;
    const power = damage("king")[i];
    red.hp[i] = power + 1;
    const orders = { gold: red, red: b.units[0]! };
    const survivor = resolve(b, orders);
    assert.equal(king(survivor.units, "red")!.hp[i], 1);
    assert.equal(survivor.events.length, 2);
    assert.equal(survivor.result, undefined);
    red.hp[i] = power;
    const n = resolve(b, orders);
    assert.equal(king(n.units, "red"), undefined);
    assert.deepEqual(n.result, { winner: "gold", reason: "regicide", final: true });
    assert.deepEqual(n.events.map(e => e.kind), ["hit", "kingFall"]);
    assert.equal(n.front, 0);
  }
});

test("a killed unit loses its remaining slot and a bare king stays in battle", () => {
  const victim = unit("red", "knight", 4, 2);
  victim.hp[0] = 1;
  const b = flank(unit("gold", "knight", 3, 2), victim);
  const n = resolve(b, hold(b));
  assert.equal(n.units.some(p => p.id === victim.id), false);
  assert.deepEqual(actorIds(n), ["gold0", "red0", "gold1"]);
  assert.equal(n.result, undefined);
});

test("the Sorcerer inserts an action immediately, including for an ally whose normal action is still due", () => {
  for (const slot of [1,2]) {
    const caster = unit("gold", "sorcerer", 1, 3, slot);
    const friend = unit("gold", "knight", 2, 3, 3-slot);
    const enemy = unit("red", "knight", 8, 3);
    const b = flank(caster, friend, enemy);
    const n = resolve(b, hold(b));
    const ids = actorIds(n);
    assert.equal(ids[ids.indexOf(caster.id)+1], friend.id);
    assert.equal(ids.filter(id => id === friend.id).length, 2);
    assert.equal(n.units.find(u => u.id === friend.id)!.x, 4);
    assert.equal(n.events.filter(e => e.kind === "cast").length, 1);
  }
});

test("no extra turns for kings or other sorcerers", () => {
  const b = flank(unit("gold", "sorcerer", 1, 1), unit("gold", "sorcerer", 2, 2, 2));
  assert.ok(!resolve(b, hold(b)).events.some(e => e.kind === "cast"));
});

test("healing recognises isolated wounds and erodes only the affected maxima", () => {
  for (const i of [0,1,2,3] as const) {
    const b = flank(unit("gold", "healer", 1, 1));
    const k = king(b.units, "gold")!;
    k.hp[i] -= healing[i] + 2;
    assert.equal(wounded(k), true);
    const n = resolve(b, hold(b));
    const patient = king(n.units, "gold")!;
    assert.equal(patient.hp[i], k.hp[i] + healing[i]);
    assert.deepEqual(patient.max, k.max.map((v, j) => j === i ? v - 1 : v));
    const again = resolve(n, hold(n));
    assert.equal(king(again.units, "gold")!.max[i], k.max[i] - 2);
    assert.equal(king(again.units, "gold")!.hp[i], k.max[i] - 2);
    assert.deepEqual(k.max, profiles.king.hp);
  }
});

test("healing clamps to the new max and stops once full", () => {
  const b = flank(unit("gold", "healer", 1, 1));
  const patient = king(b.units, "gold")!;
  patient.hp[0]--;
  patient.hp[1] -= healing[1];
  const n = resolve(b, hold(b));
  const k = king(n.units, "gold")!;
  assert.deepEqual(k.hp, patient.max.map((hp, i) => i < 2 ? hp - 1 : hp));
  assert.equal(wounded(k), false);
  assert.deepEqual(king(resolve(n, hold(n)).units, "gold")!.max, k.max);
});

test("healing earlier can avert regicide, healing later cannot revive the king", () => {
  const b = flank(unit("gold", "healer", 1, 0), unit("red", "knight", 0, 1));
  king(b.units, "gold")!.hp[0] = 15;
  assert.equal(resolve(b, hold(b)).result, undefined);
  assert.equal(resolve({ ...b, first: "red" }, hold(b)).result?.reason, "regicide");
});

test("a Priest saves a diagonally adjacent King over closer and stacked bodies and the King can act next turn", () => {
  const red = unit("red", "king", 5, 3);
  red.hp[0] = damage("king")[0];
  const b = position(unit("gold", "king", 4, 3), red, unit("red", "priest", 6, 4));
  b.fallen = [
    { x: 5, y: 4, identity: { side: "red", role: "wolf" } },
    { x: 5, y: 3, identity: { side: "red", role: "knight" } },
  ];
  const n = resolve(b, { gold: red, red: b.units[0]! });
  assert.deepEqual(n.events.map(e => e.kind), ["hit", "kingFall", "revive"]);
  assert.equal(n.result, undefined);
  assert.deepEqual(n.fallen, b.fallen);
  const saved = king(n.units, "red")!;
  assert.equal(square(saved), square(red));
  assert.equal(saved.slot, 0);
  assert.deepEqual(saved.hp, Array(4).fill(revival.revivedHP));
  assert.deepEqual(saved.max, profiles.king.hp);
  assert.deepEqual(n.units.find(u => u.role === "priest")!.hp, profiles.priest.hp.map(hp => Math.floor(hp * (1 - revival.costFraction))));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen.map(publicCell)), n.fallen.map(publicCell));
  assert.equal(actorIds(resolve(n, { ...hold(n), red: { x: 6, y: 3 } }))[0], saved.id);
});

test("a king revived and slain again in the same turn leaves just one body", () => {
  const red = unit("red", "king", 5, 3);
  red.hp[0] = damage("knight")[0];
  const b = position(unit("gold", "king", 0, 0), red, unit("gold", "knight", 4, 3),
    unit("red", "priest", 6, 4), unit("gold", "monk", 4, 4, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "hit", "kingFall", "revive", "hit", "kingFall"]);
  assert.deepEqual(n.fallen.map(square), ["F4"]);
  assert.deepEqual(n.result, { winner: "gold", reason: "regicide", final: true });
});

test("a later retaliation can draw the war and a last Priest can still decide it", () => {
  const b = flank(unit("gold", "knight", 8, 6), unit("red", "knight", 1, 0));
  b.inactiveTurns = stalemateLimit(b.settings) - 1;
  for (const u of b.units) if (u.role === "king") u.hp[0] = damage("knight")[0];
  const draw = resolve(b, hold(b));
  assert.deepEqual(draw.result, { winner: null, reason: "draw", final: true });
  assert.deepEqual(draw.events.map(e => e.kind), ["hold", "hold", "hit", "kingFall", "hit", "kingFall"]);
  b.units.push(unit("red", "priest", 8, 5, 2));
  const saved = resolve(b, hold(b));
  assert.deepEqual(saved.result, { winner: "red", reason: "regicide", final: true });
  assert.deepEqual(saved.fallen.map(square), ["A1"]);
});

test("archer backs off at contact, shoots at range three and closes at four", () => {
  for (const distance of [1,3,4]) {
    const b = flank(unit("gold", "archer", 3, 3), unit("red", "knight", 3+distance, 3));
    const n = resolve(b, hold(b));
    const a = n.units.find(u => u.role === "archer")!;
    assert.equal(a.x, distance === 1 ? 2 : distance === 3 ? 3 : 4);
    if (distance === 3) assert.deepEqual(n.units.find(u => u.role === "knight")!.hp, afterHits(profiles.knight.hp, "archer"));
  }
});

test("a blocked advance tries the clockwise sidestep first", () => {
  const b = flank(unit("gold", "knight", 3, 3), unit("gold", "healer", 4, 3, 2), unit("red", "knight", 7, 3));
  const n = resolve(b, hold(b));
  assert.equal(square(n.units.find(u => u.id === "gold1")!), "E5");
});

test("equal distances favour the earlier enemy slot even if the later slot was placed first", () => {
  const attacker = unit("gold", "knight", 4, 3);
  const earlier = unit("red", "knight", 5, 3, 1);
  const later = unit("red", "knight", 4, 4, 2);
  const b = flank(attacker, later, earlier);
  const strike = resolve(b, hold(b)).events[2];
  assert.ok(strike?.kind === "hit");
  assert.equal(strike.target.id, earlier.id);
});

test("a wounded archer retreats while a wounded knight with another knight still fights", () => {
  const knight = unit("gold", "knight", 3, 3);
  const archer = unit("gold", "archer", 3, 4, 2);
  knight.hp[2] = archer.hp[2] = retreatHP.standard[2] - 1;
  const b = flank(knight, archer, unit("gold", "knight", 1, 1, 3), unit("red", "knight", 4, 3));
  const n = resolve(b, hold(b));
  assert.equal(n.events[2]?.kind, "hit");
  assert.equal(square(n.units.find(u => u.id === archer.id)!), "C5");
});

test("a healer holds beside a healthy escort while a necromancer without a body sidesteps", () => {
  for (const role of ["healer", "necromancer"] as const) {
    const b = flank(unit("gold", role, 2, 3), unit("gold", "knight", 3, 3, 2));
    const n = resolve(b, hold(b));
    assert.equal(square(n.units.find(u => u.role === role)!), role === "healer" ? "C4" : "D5");
  }
});

test("a wounded last knight can retreat into reserve without ending the battle", () => {
  const knight = unit("gold", "knight", 0, 3);
  knight.hp[1] = retreatHP.standard[1] - 1;
  const b = flank(knight);
  const n = resolve(b, hold(b));
  assert.equal(n.reserve[0]?.id, knight.id);
  assert.equal(n.result, undefined);
});

test("only the army backed against the sea loses its route to reserve", () => {
  for (const side of ["gold", "red"] as const) {
    const gold = unit("gold", "mercenary", 0, 3);
    const red = unit("red", "mercenary", WIDTH - 1, 3);
    gold.hp[0] = red.hp[0] = retreatHP.standard[0] - 1;
    const b = flank(gold, red);
    b.front = side === "gold" ? -COAST : COAST;
    const n = resolve(b, hold(b));
    const stranded = side === "gold" ? gold : red;
    const to = { x: stranded.x, y: side === "gold" ? 2 : 4 };
    assert.deepEqual(n.units.find(u => u.id === stranded.id), { ...stranded, ...to });
    assert.deepEqual(n.reserve.map(u => u.side), [other(side)]);
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
    assert.equal(n.inactiveTurns, 1);
    assert.equal(n.result, undefined);
  }
});

test("a retreating follower takes the other sidestep when a pillar blocks the preferred one", () => {
  const fighter = unit("gold", "mercenary", 0, 3);
  fighter.hp[0] = retreatHP.standard[0] - 1;
  const b = flank(fighter);
  b.front = -COAST;
  b.pillars = [{ x: 0, y: 2 }];
  assert.deepEqual(rules.mercenary(fighter, b), { kind: "move", to: { x: 0, y: 4 } });
});

test("at zero coast both fast retreats use the second step to run along the shore", () => {
  const fairy = unit("gold", "fairy", 1, 2);
  const beast = unit("red", "beast", WIDTH - 2, 4);
  fairy.hp[0] = retreatHP.standard[0] - 1;
  beast.hp[0] = retreatHP.beast - 1;
  const b = flank(fairy, beast);
  b.settings = { ...b.settings, coast: 0 };
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.flatMap(e => e.kind === "move" ? [e.to] : []), [
    { x: 0, y: 2 }, { x: 0, y: 1 }, { x: WIDTH - 1, y: 4 }, { x: WIDTH - 1, y: 5 },
  ]);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  const next = resolve(n, hold(n));
  // Both Kings block the preferred direction. Each follower doubles back.
  assert.deepEqual(next.events.map(e => e.kind), ["hold", "hold", "move", "move", "move", "move"]);
  assert.equal(next.reserve.length, 0);
  assert.equal(next.inactiveTurns, 2);
});

test("a fighter trapped between a pillar and an ally holds, then fights again after healing", () => {
  const fighter = unit("gold", "mercenary", 0, 3);
  fighter.hp[0] = retreatHP.standard[0] - 1;
  const b = position(unit("gold", "king", 0, 0), unit("red", "king", 1, 3),
    fighter, unit("gold", "healer", 0, 4, 2));
  b.front = -COAST;
  b.pillars = [{ x: 0, y: 2 }];
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "hold", "heal"]);
  const next = resolve(n, hold(n));
  assert.ok(next.events.some(e => e.kind === "hit" && e.actor.id === fighter.id));
});

test("withdrawal stops the queue, shifts survivors, banks the winner's stragglers and kills the loser's", () => {
  for (const winner of ["gold", "red"] as const) {
    const b = flank(unit("gold", "knight", 7, 3), unit("gold", "archer", 2, 2, 2),
      unit("red", "knight", 1, 1), unit("red", "archer", 6, 4, 2));
    if (winner === "red") {
      for (const u of b.units) {
        u.x = WIDTH - 1 - u.x;
        u.side = u.side === "gold" ? "red" : "gold";
      }
    }
    const loser = winner === "gold" ? "red" : "gold";
    b.first = loser;
    const loserKing = king(b.units, loser)!;
    loserKing.hp[0] = 10;
    loserKing.max[0] = 70;
    const veteran = b.units.find(u => u.id === "gold1")!;
    veteran.hp[2] = 17;
    veteran.max[2] = 75;
    const n = resolve(afterProgress(b), { ...hold(b), [loser]: "withdraw" });
    assert.equal(n.result?.winner, winner);
    assert.deepEqual(n.events.map(e => e.kind), ["withdraw","shift"]);
    assert.equal(n.front, winner === "gold" ? 3 : -3);
    assert.equal(n.units.find(u => u.id === veteran.id)!.x, winner === "gold" ? 4 : 5);
    assert.deepEqual(n.reserve.map(u => u.id).sort(), ["gold0","gold2","red0"]);
    assert.ok(![...n.units, ...n.reserve].some(u => u.id === "red1"));
    const fresh = nextBattle(n);
    assert.equal(fresh.mobilization[winner].columns, 1);
    assert.equal(fresh.mobilization[loser].columns, 4);
    assert.equal(fresh.coins[loser], b.coins[loser] + 3);
    assert.equal(fresh.coins[winner], b.coins[winner]);
    assert.equal(fresh.units.length, 2);
    assert.equal(new Set(fresh.units.map(square)).size, 2);
    assert.deepEqual(fresh.reserve.map(u => u.id).sort(), ["gold0","gold2","red0"]);
    assert.equal(king(fresh.reserve, loser)!.source, "reserve");
    assert.deepEqual(king(fresh.reserve, loser)!.hp, profiles.king.hp);
    assert.deepEqual(king(fresh.reserve, loser)!.max, profiles.king.hp);
    const kept = fresh.units.find(u => u.id === veteran.id)!;
    assert.equal(kept.hp[2], 17);
    assert.equal(kept.max[2], 75);
    assert.equal(kept.source, "survivor");
    assert.equal(n.reserve[0]!.hp[0], 10);
  }
});

test("a counterattack opens the slide plus one column but each homeland column pays a levy just once", () => {
  let battle = opening({ ...DEFAULT_SETTINGS, obstacles: 0, startingCoins: { gold: 0, red: 0 } });
  function shift(gain: number, gold: number, red: number) {
    const loser = gain > 0 ? "red" : "gold";
    const winner = other(loser);
    deployKing(battle, loser);
    deployKing(battle, winner);
    Object.assign(king(battle.units, loser)!, { x: loser === "gold" ? 0 : WIDTH - 1, y: 3 });
    // Move the leading king to the required depth before the opposing withdrawal.
    king(battle.units, winner)!.x = WIDTH / 2 + gain - Number(gain > 0);
    king(battle.units, winner)!.y = 0;
    const before = structuredClone(battle);
    const end = resolve(afterProgress(battle), { ...hold(battle), [loser]: "withdraw" });
    const next = nextBattle(end);
    assert.deepEqual(battle, before);
    assert.deepEqual(end.coins, before.coins);
    assert.equal(next.front, before.front + gain);
    assert.equal(next.mobilization[winner].columns, 1);
    assert.equal(next.mobilization[loser].columns, 1 + Math.abs(gain));
    assert.deepEqual(next.coins, { gold, red });
    battle = next;
  }
  shift(3, 0, 3);  // 0 to +3
  shift(-2, 0, 3); // +3 to +1, still in Red territory
  shift(2, 0, 3);  // previously levied ground
  shift(-5, 2, 3); // +3 to −2, only two new Gold columns
  shift(5, 2, 3);
  shift(1, 2, 4);  // +3 to +4
  assert.equal(opening().mobilization.red.deepestLoss, 0);
});

test("both camps can recruit and return reserves, the winner only at the rear", () => {
  for (const side of ["gold", "red"] as const) {
    const b = flank(unit(side, "knight", side === "gold" ? 7 : 2, 2));
    const spare = buy(b, side, "healer")!;
    const loser = other(side);
    const next = nextBattle(resolve(afterProgress(b), { ...hold(b), [loser]: "withdraw" }));
    const cell = (depth: number, y: number) => ({ x: side === "gold" ? depth : WIDTH - 1 - depth, y });
    const recruit = buy(next, side, "monk")!;
    assert.ok(!place(next, side, spare.id, cell(1, 0)));
    assert.ok(!place(next, side, recruit.id, cell(1, 1)));
    assert.ok(place(next, side, spare.id, cell(0, 0)));
    assert.ok(place(next, side, recruit.id, cell(0, 1)));
    assert.ok(!place(next, side, recruit.id, cell(1, 1)));
    assert.ok(place(next, side, recruit.id, null));
    const defender = buy(next, loser, "guard")!;
    assert.ok(!place(next, loser, defender.id, cell(5, 0)));
    assert.ok(place(next, loser, defender.id, cell(6, 0)));
  }
});

test("the minimum advance is one, and the first withdrawal wins priority even if both kings retreat", () => {
  const b = flank();
  assert.equal(advance(b, "red"), -1);
  assert.equal(advance(b, "gold"), 1);
  const n = resolve(afterProgress(b), { gold: "withdraw", red: "withdraw" });
  assert.equal(n.front, -1);
  assert.equal(n.result?.winner, "red");
});

test("a full opening advance reaches the coast and lets the defender deploy across midfield", () => {
  for (const winner of ["gold", "red"] as const) {
    const loser = other(winner);
    const lead = unit(winner, "knight", winner === "gold" ? 9 : 0, 3);
    const b = flank(lead);
    const end = resolve(afterProgress(b), { ...hold(b), [loser]: "withdraw" });
    assert.equal(end.front, winner === "gold" ? 5 : -5);
    const next = nextBattle(end);
    assert.equal(next.mobilization[winner].columns, 1);
    assert.equal(next.mobilization[loser].columns, 6);
    assert.equal(next.coins[loser], b.coins[loser] + 5);
    const guard = buy(next, loser, "guard")!;
    const x = winner === "gold" ? 4 : 5;
    assert.ok(!place(next, loser, guard.id, { x, y: 3 })); // The Knight holds this square.
    assert.ok(!place(next, loser, guard.id, { x: winner === "gold" ? 3 : 6, y: 2 }));
    assert.ok(place(next, loser, guard.id, { x, y: 2 }));
    deployKing(next, winner);
    deployKing(next, loser);
    assert.deepEqual(resolve(next, { ...hold(next), [loser]: "withdraw" }).result,
      { winner, reason: "sea", final: true });
  }
});

test("reaching either coast allows a last stand. The next retreat into the sea loses the war", () => {
  for (const side of ["gold","red"] as const) {
    const b = flank(unit("red", "knight", 1, 3), unit("gold", "knight", 8, 3));
    const direction = side === "gold" ? -1 : 1;
    b.front = direction * (COAST - 1);
    const n = resolve(afterProgress(b), { ...hold(b), [side]: "withdraw" });
    assert.equal(n.front, direction * COAST);
    assert.equal(n.result?.final, false);
    const fresh = nextBattle(n);
    assert.equal(fresh.mobilization[side].columns, 2);
    assert.equal(fresh.mobilization[side].levy, 1);
    deployKing(fresh, "gold");
    deployKing(fresh, "red");
    const k = king(fresh.units, side)!;
    k.x = side === "gold" ? 0 : WIDTH - 1;
    k.y = 5;
    const lost = resolve(fresh, { ...hold(fresh), [side]: "withdraw" });
    assert.equal(lost.result?.reason, "sea");
    assert.equal(lost.result?.final, true);
    assert.equal(lost.front, n.front);
    assert.ok(!lost.reserve.some(u => u.id === k.id));
    assert.throws(() => nextBattle(lost));
  }
});

test("the practice king can choose a fatal retreat, but a human in the same position can hold", () => {
  const b = flank(unit("gold", "knight", 5, 6));
  b.front = COAST;
  king(b.units, "red")!.hp[0] = 20;
  assert.equal(aiOrder(b, "red"), "withdraw");
  assert.equal(resolve(b, hold(b)).result, undefined);
  assert.deepEqual(resolve(b, { ...hold(b), red: aiOrder(b, "red") }).result,
    { winner: "gold", reason: "sea", final: true });
});

test("public events replay the final board exactly and never disclose hidden values", () => {
  let seed = 120;
  const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  for (let i = 0; i < 35; i++) {
    let b = formation(random);
    for (let step = 0; step < 40 && !b.result; step++) {
      const k = king(b.units, "gold")!;
      const choices = [];
      for (let x = k.x - 1; x <= k.x + 1; x++) {
        for (let y = k.y - 1; y <= k.y + 1; y++) {
          if (legal(b, "gold", { x, y })) choices.push({ x, y });
        }
      }
      const gold = automaticKing(k) ? publicCell(k)
        : i % 3 === 0 && legal(b, "gold", "withdraw") ? "withdraw" : choices[(i + step) % choices.length]!;
      const n = resolve(b, { gold, red: aiOrder(b, "red") });
      assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
      assert.deepEqual(n.events.reduce(bouldersAfter, b.boulders), n.boulders);
      assert.deepEqual(n.events.reduce(fallenAfter, b.fallen.map(publicCell)), n.fallen.map(publicCell));
      assert.doesNotMatch(JSON.stringify(n.events), /"(hp|max|power|damage|hitsTaken|armour|cost|regenerate|roleState|nextState|strength)":/);
      assert.equal(new Set(n.units.map(square)).size, n.units.length);
      assert.ok(n.units.every(u => inside(u, b.settings) && u.hp.every((v, j) => v > 0 && v <= u.max[j]!)));
      b = n;
    }
  }
});

test("a purchased unit drops one coin and only one Leprechaun can loot it", () => {
  const gold = unit("gold", "king", 1, 3);
  const first = unit("gold", "leprechaun", 2, 2);
  const second = unit("gold", "leprechaun", 2, 4, 2);
  const b = position(gold, unit("red", "king", 9, 6), first, second);
  const knight = buy(b, "red", "knight")!;
  assert.ok(place(b, "red", knight.id, { x: 5, y: 3 }));
  knight.x = 2;
  knight.hp[0] = damage("king")[0];
  const cell = { x: 2, y: 3 };
  b.fallen = [cell]; // An older body here has already been looted.
  const n = resolve(b, { ...hold(b), gold: cell });
  assert.deepEqual(n.events.flatMap(e => e.kind === "loot" ? [[e.actor.id, e.body]] : []), [[first.id, cell]]);
  assert.deepEqual(n.fallen, [cell, { ...cell, identity: { side: "red", role: "knight" } }]);
  assert.equal(n.coins.gold, b.coins.gold + 1);
  assert.equal(resolve(n, hold(n)).coins.gold, n.coins.gold);
  assert.deepEqual(b.fallen, [cell]);
});

test("a Leprechaun chooses the closest coin source, retreats at low HP and holds with no target", () => {
  const thief = unit("gold", "leprechaun", 4, 3);
  assert.deepEqual(thief.hp, profiles.leprechaun.hp);
  const red = unit("red", "king", 7, 3);
  const b = position(unit("gold", "king", 0, 0), red, thief);
  b.fallen = [{ x: 4, y: 3 }, { x: 4, y: 5, coin: true }];
  assert.deepEqual(rules.leprechaun(thief, b), { kind: "move", to: { x: 4, y: 4 } });
  b.fallen[1]!.y = 0;
  red.x = 6;
  assert.deepEqual(rules.leprechaun(thief, b), { kind: "move", to: { x: 5, y: 3 } });
  red.x = 5;
  assert.equal(rules.leprechaun(thief, b).kind, "steal");
  thief.hp[0] = retreatHP.standard[0] - 1;
  assert.deepEqual(rules.leprechaun(thief, b), { kind: "move", to: { x: 3, y: 3 } });
  thief.hp[0] = retreatHP.standard[0];
  b.coins.red = 0;
  b.fallen = [{ x: 4, y: 3 }, { x: 10, y: 3, coin: true }];
  assert.deepEqual(rules.leprechaun(thief, b), { kind: "hold" });
});

test("adjacent Leprechauns transfer one coin per activation until the bank is empty", () => {
  const b = flank(unit("gold", "leprechaun", 8, 6), unit("gold", "leprechaun", 8, 5, 2));
  b.coins = { gold: 0, red: 3 };
  const first = resolve(b, hold(b));
  assert.deepEqual(first.coins, { gold: 2, red: 1 });
  const second = resolve(first, hold(first));
  assert.deepEqual(second.coins, { gold: 3, red: 0 });
  assert.deepEqual(second.events.map(e => e.kind), ["hold", "hold", "steal", "hold"]);
  assert.deepEqual(first.coins, { gold: 2, red: 1 });
  assert.deepEqual(king(second.units, "red")!.hp, profiles.king.hp);
});

test("a King drops its unlooted coin only with a funded treasury at death", () => {
  for (const lootFirst of [false, true]) {
    const b = opening();
    for (const u of [...b.reserve]) {
      assert.equal(u.coin, true);
      assert.ok(place(b, u.side, u.id, { x: u.side === "gold" ? 4 : 5, y: 3 }));
    }
    const victim = king(b.units, "gold")!;
    victim.hp[0] = damage("king")[0];
    b.coins = { gold: 1, red: 0 };
    const orders = { ...hold(b), red: victim };
    const broke = resolve({ ...b, coins: { gold: 0, red: 1 } }, orders);
    assert.equal(broke.fallen.length, 1);
    assert.equal(broke.fallen[0]?.coin, undefined);
    const fallen = resolve(b, orders);
    assert.equal(fallen.fallen[0]?.coin, true);
    assert.deepEqual(fallen.coins, b.coins);
    b.units.push(unit("gold", "priest", 3, 3, 2));
    if (lootFirst) b.units.push(unit("gold", "leprechaun", 4, 4));
    const n = resolve(b, orders);
    assert.equal(king(n.units, "gold")!.coin, lootFirst ? undefined : true);
    assert.equal(n.coins.gold, 1 + Number(lootFirst));
    n.units = n.units.filter(u => u.role === "king");
    const again = resolve(n, { ...hold(n), red: { x: 4, y: 3 } });
    assert.equal(again.fallen.length, 1);
    assert.equal(again.fallen[0]?.coin, lootFirst ? undefined : true);
    assert.doesNotMatch(JSON.stringify(n.events), /"coin":/);
  }
});

test("wolves carry no coins and purchased followers keep theirs when cadavers shift", () => {
  const b = flank();
  buy(b, "red", "wolf");
  buy(b, "red", "knight");
  assert.deepEqual(b.reserve.map(u => u.coin), [undefined, undefined, true]);
  for (const [i, recruit] of [...b.reserve].entries()) {
    assert.ok(place(b, "red", recruit.id, { x: 5, y: 2 + i }));
    recruit.x = 0;
  }
  const n = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(n.fallen, [
    { x: -1, y: 2, identity: { side: "red", role: "wolf" } },
    { x: -1, y: 3, identity: { side: "red", role: "wolf" } },
    { x: -1, y: 4, identity: { side: "red", role: "knight" }, coin: true },
  ]);
  assert.deepEqual(nextBattle(n).fallen, n.fallen);
});

test("fallen pieces stack anonymously and do not block a step or deployment", () => {
  const target = unit("red", "knight", 4, 2);
  target.hp[0] = damage("king")[0];
  const b = position(unit("gold", "king", 3, 2), target, unit("red", "king", 9, 5));
  const cell = { x: 4, y: 2 };
  b.fallen = [cell];
  const n = resolve(b, { ...hold(b), gold: cell });
  assert.deepEqual(n.fallen.map(publicCell), [cell, cell]);
  assert.deepEqual(b.fallen, [cell]);
  const step = resolve(n, { ...hold(n), gold: cell });
  assert.equal(square(king(step.units, "gold")!), "E3");
  assert.deepEqual(step.fallen, n.fallen);
  const fresh = opening();
  fresh.fallen = n.fallen;
  assert.ok(place(fresh, "gold", buy(fresh, "gold", "healer")!.id, cell));
  assert.equal(fresh.fallen.length, 2);
});

test("the front carries bodies, including losses beyond the edge, back into view", () => {
  const b = flank(unit("red", "knight", 0, 2));
  b.fallen = [{ x: 0, y: 1 }, { x: 4, y: 1 }];
  const n = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(n.fallen.map(publicCell), [{ x: -1, y: 1 }, { x: 3, y: 1 }, { x: -1, y: 2 }]);
  const next = nextBattle(n);
  deployKing(next, "gold");
  deployKing(next, "red");
  const back = resolve(afterProgress(next), { ...hold(next), gold: "withdraw" });
  assert.deepEqual(back.fallen.map(publicCell), [...b.fallen, { x: 0, y: 2 }]);
});

test("a Priest approaches the nearest eligible, uncovered friendly cadaver", () => {
  const priest = unit("gold", "priest", 3, 3);
  const b = flank(priest, unit("gold", "flagbearer", 4, 4, 2));
  b.fallen = [
    { x: 2, y: 3, identity: { side: "red", role: "knight" } },
    { x: 3, y: 2, identity: { side: "gold", role: "priest" } },
    { x: 4, y: 2, identity: { side: "gold", role: "zombie" } },
    { x: 3, y: 4, identity: { side: "gold", role: "skeleton" } },
    { x: 2, y: 4, identity: { side: "gold", role: "ghoul" } },
    { x: 2, y: 2, identity: { side: "gold", role: "fairy" } },
    { x: 4, y: 4, identity: { side: "gold", role: "archer" } },
    { x: 5, y: 3, identity: { side: "gold", role: "monk" } },
  ];
  assert.deepEqual(rules.priest(priest, b), { kind: "move", to: { x: 4, y: 3 } });
  b.fallen.pop();
  assert.deepEqual(rules.priest(priest, b), { kind: "hold" });
});

test("a covered, distant or enemy King never takes priority over an exposed friendly body", () => {
  const priest = unit("gold", "priest", 3, 3);
  const b = position(priest, unit("red", "guard", 4, 3));
  const wolf = { x: 2, y: 2, identity: { side: "gold", role: "wolf" } } as const;
  for (const body of [
    { x: 4, y: 3, identity: { side: "gold", role: "king" } },
    { x: 5, y: 3, identity: { side: "gold", role: "king" } },
    { x: 3, y: 2, identity: { side: "red", role: "king" } },
  ] as const) {
    b.fallen = [body, wolf];
    const choice = rules.priest(priest, b);
    assert.ok(choice.kind === "revive" && choice.body === wolf);
  }
});

test("an idle Priest follows the closest revivable ally, including support roles, and stops beside it", () => {
  const priest = unit("gold", "priest", 3, 3);
  const b = position(unit("gold", "king", 2, 3), unit("red", "king", 9, 6), priest,
    unit("gold", "ghost", 2, 2, 2), unit("gold", "automaton", 3, 2, 3),
    unit("gold", "skeleton", 4, 2, 4), unit("gold", "zombie", 2, 4, 5),
    unit("gold", "priest", 3, 4, 6), unit("red", "knight", 4, 4));
  assert.deepEqual(rules.priest(priest, b), { kind: "hold" });
  king(b.units, "gold")!.x = 0;
  assert.deepEqual(rules.priest(priest, b), { kind: "move", to: { x: 2, y: 3 } });
  b.units.push(unit("gold", "knight", 0, 4, 7), unit("gold", "healer", 5, 3, 8));
  assert.deepEqual(rules.priest(priest, b), { kind: "move", to: { x: 4, y: 3 } });
  priest.x = 4;
  assert.deepEqual(rules.priest(priest, b), { kind: "hold" });
});

test("a wounded Priest retreats instead of following an ally", () => {
  const priest = unit("gold", "priest", 3, 3);
  const b = flank(priest, unit("gold", "beast", 5, 3, 2));
  priest.hp[0] = retreatHP.priest[0] - 1;
  assert.deepEqual(rules.priest(priest, b), { kind: "move", to: { x: 2, y: 3 } });
});

test("a Priest revives a newly killed ally as its own race with revival HP in every pool", () => {
  const red = unit("red", "king", 5, 3);
  const b = position(unit("gold", "king", 0, 0), red);
  const priest = buy(b, "gold", "priest")!;
  const knight = buy(b, "gold", "knight")!;
  assert.deepEqual(priest.hp, profiles.priest.hp);
  assert.ok(place(b, "gold", priest.id, { x: 3, y: 2 }));
  assert.ok(place(b, "gold", knight.id, { x: 4, y: 3 }));
  knight.hp[0] = damage("king")[0];

  const n = resolve(b, { ...hold(b), red: knight });
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hit", "revive"]);
  const caster = n.units.find(u => u.id === priest.id)!;
  assert.deepEqual(caster.hp, profiles.priest.hp.map(hp => Math.floor(hp * (1 - revival.costFraction))));
  assert.deepEqual(caster.max, priest.max);
  const restored = n.units.find(u => u.source === "revived")!;
  assert.equal(restored.role, "knight");
  assert.equal(restored.side, "gold");
  assert.equal(restored.coin, true);
  assert.notEqual(restored.id, knight.id);
  assert.deepEqual(restored.hp, Array(4).fill(revival.revivedHP));
  assert.deepEqual(restored.max, profiles.knight.hp);
  assert.deepEqual(n.fallen, []);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("revival drains current HP and sends a depleted Priest toward reserve", () => {
  const priest = unit("gold", "priest", 4, 3);
  priest.hp = [39, 29, 63, 29];
  const b = flank(priest);
  b.fallen = [
    { x: 5, y: 3, identity: { side: "gold", role: "knight" } },
    { x: 5, y: 4, identity: { side: "gold", role: "knight" } },
  ];
  const n = resolve(b, hold(b));
  assert.deepEqual(n.units.find(u => u.id === priest.id)!.hp, [31, 23, 50, 23]);
  const fled = resolve(n, hold(n));
  assert.equal(square(fled.units.find(u => u.id === priest.id)!), "D4");
  assert.deepEqual(fled.units.find(u => u.id === priest.id)!.hp, [31, 23, 50, 23]);
  assert.deepEqual(fled.fallen, [b.fallen[1]]);
});

test("resurrection consumes exactly the eligible body in a stack and keeps its coin only if unlooted", () => {
  for (const lootFirst of [false, true]) {
    const priest = unit("gold", "priest", 3, 3, 2);
    const b = flank(priest);
    if (lootFirst) b.units.push(unit("gold", "leprechaun", 3, 4));
    const enemy = { x: 4, y: 3, identity: { side: "red", role: "monk" } } as const;
    const corpse = { x: 4, y: 3, coin: true, identity: { side: "gold", role: "archer" } } as const;
    b.fallen = [enemy, corpse];
    const n = resolve(b, hold(b));
    assert.deepEqual(n.fallen, [enemy]);
    assert.equal(n.units.find(u => u.source === "revived")!.coin, lootFirst ? undefined : true);
    assert.equal(n.coins.gold, b.coins.gold + Number(lootFirst));
    assert.deepEqual(b.fallen, [enemy, corpse]);
    assert.deepEqual(n.events.reduce(fallenAfter, b.fallen.map(publicCell)), n.fallen.map(publicCell));
    assert.doesNotMatch(JSON.stringify(n.events), /"(identity|coin|hp|max)":/);
  }
});

test("a necromancer raises a fresh enemy casualty immediately, without inheriting its slot", () => {
  const victim = unit("red", "knight", 4, 2);
  victim.hp[0] = damage("king")[0];
  const mage = unit("gold", "necromancer", 2, 4);
  const b = position(unit("gold", "king", 3, 2), mage, unit("red", "king", 9, 6), victim);
  const n = resolve(b, { ...hold(b), gold: { x: 4, y: 2 } });
  assert.deepEqual(n.events.map(e => e.kind), ["hit", "hold", "raise"]);
  const raised = n.units.find(u => u.role === "skeleton")!;
  assert.equal(raised.side, "gold");
  assert.equal(square(raised), "E3");
  assert.equal(raised.source, "raised");
  assert.deepEqual(raised.hp, profiles.skeleton.hp);
  assert.deepEqual(raised.max, raised.hp);
  assert.deepEqual(mage.hp, profiles.necromancer.hp);
  assert.deepEqual(n.coins, b.coins);
  assert.deepEqual(n.fallen, []);
  assert.deepEqual(b.fallen, []);
  assert.ok(!actorIds(n).includes(raised.id));
  const next = resolve(n, hold(n));
  assert.ok(actorIds(next).includes(raised.id));
  assert.equal(square(next.units.find(u => u.id === raised.id)!), "F4");
});

test("only uncovered bodies on the field count, even with the caster on a body", () => {
  const mage = unit("gold", "necromancer", 1, 2);
  const b = position(unit("gold", "king", 0, 1), mage, unit("red", "king", 2, 2));
  b.fallen = [{ x: 0, y: 1 }, { x: 1, y: 2 }, { x: 2, y: 2 }, { x: -1, y: 2 }];
  const covered = resolve(b, hold(b));
  assert.ok(!covered.events.some(e => e.kind === "raise"));
  assert.deepEqual(covered.fallen, b.fallen);
  b.fallen.push({ x: 5, y: 5 }, { x: 1, y: 5 });
  const approaching = resolve(b, hold(b));
  assert.equal(square(approaching.units.find(u => u.id === mage.id)!), "B4");
  assert.deepEqual(approaching.fallen, b.fallen);
  // The caster just uncovered B3. Its next activation must recheck the field.
  const raised = resolve(approaching, hold(approaching));
  assert.equal(square(raised.units.find(u => u.role === "skeleton")!), "B3");
  assert.deepEqual(raised.fallen, b.fallen.filter(c => square(c) !== "B3"));
});

test("the first caster takes one usable body from a stack and blocks the second caster", () => {
  for (const side of ["gold", "red"] as const) {
    const b = flank(unit("gold", "necromancer", 3, 3), unit("red", "necromancer", 5, 3));
    b.first = side;
    const cell = { x: 4, y: 3 };
    b.fallen = [cell, cell];
    const n = resolve(b, hold(b));
    assert.deepEqual(n.units.filter(u => u.role === "skeleton").map(u => u.side), [side]);
    assert.deepEqual(n.fallen, [cell]);
    assert.equal(b.fallen.length, 2);
    assert.equal(n.events.filter(e => e.kind === "raise").length, 1);
    assert.equal(new Set(n.units.map(square)).size, n.units.length);
  }
});

test("a Ghost leaves no body, cannot become a Zombie and preserves bones on its square", () => {
  const ghost = unit("red", "ghost", 3, 3);
  assert.deepEqual(ghost.hp, profiles.ghost.hp);
  ghost.hp[0] = 1;
  for (const role of ["zombie", "samurai", "wizard"] as const) {
    ghost.hp[3] = 1;
    const b = flank(unit("gold", role, 2, 3), ghost);
    b.fallen = [{ x: 3, y: 3 }];
    const n = resolve(b, hold(b));
    assert.ok(!n.units.some(u => u.id === ghost.id));
    assert.ok(!n.events.some(e => e.kind === "convert"));
    assert.deepEqual(n.fallen, b.fallen);
    assert.deepEqual(n.events.reduce(fallenAfter, b.fallen), b.fallen);
  }
  const b = flank(unit("red", "ghost", 0, 3));
  assert.deepEqual(resolve(afterProgress(b), { ...hold(b), red: "withdraw" }).fallen, []);
});

test("a shattered skeleton leaves no body for the next caster or playback", () => {
  const bones = unit("red", "skeleton", 1, 1);
  bones.hp[1] = damage("king")[1];
  const mage = unit("gold", "necromancer", 2, 2);
  const b = flank(bones, mage);
  const died = resolve(b, { ...hold(b), gold: { x: 1, y: 1 } });
  assert.ok(!died.units.some(u => u.role === "skeleton"));
  assert.deepEqual(died.fallen, []);
  assert.deepEqual(died.events.reduce(fallenAfter, b.fallen), []);
  assert.ok(!died.events.some(e => e.kind === "raise"));
});

test("shattering leaves older bodies untouched and available to a later caster", () => {
  const bones = unit("red", "skeleton", 1, 1);
  bones.hp[1] = damage("king")[1];
  const b = flank(bones);
  const cell = { x: 1, y: 1 };
  b.fallen = [cell, cell];
  const died = resolve(b, { ...hold(b), gold: cell });
  assert.deepEqual(died.fallen, [cell, cell]);
  b.units.push(unit("gold", "necromancer", 2, 2));
  const raised = resolve(b, { ...hold(b), gold: cell });
  assert.deepEqual(raised.fallen, [cell]);
  assert.deepEqual(raised.units.filter(u => u.role === "skeleton").map(u => u.side), ["gold"]);
});

test("skeletons lost beyond the field leave no body when the front returns", () => {
  const b = flank(unit("red", "skeleton", 0, 1), unit("red", "knight", 0, 2, 2));
  const shifted = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(shifted.fallen.map(publicCell), [{ x: -1, y: 2 }]);
  const next = nextBattle(shifted);
  deployKing(next, "gold");
  deployKing(next, "red");
  const back = resolve(afterProgress(next), { ...hold(next), gold: "withdraw" });
  assert.deepEqual(back.fallen.map(publicCell), [{ x: 0, y: 2 }]);
});

test("a wounded skeleton fights at contact alongside a lone knight and deals its own damage", () => {
  const bones = unit("gold", "skeleton", 4, 2);
  bones.hp[0] = 1;
  const b = position(unit("gold", "king", 0, 3), unit("red", "king", 5, 3),
    bones, unit("gold", "knight", 0, 0, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "skeleton"));
  assert.equal(square(n.units.find(u => u.id === bones.id)!), "E3");
});

test("a sorcerer can give a necromancer two distinct raises, with identical public playback", () => {
  const b = flank(unit("gold", "sorcerer", 2, 3), unit("gold", "necromancer", 3, 3, 2));
  b.fallen = [{ x: 4, y: 4 }, { x: 4, y: 2 }];
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "cast", "raise", "raise"]);
  const summons = n.units.filter(u => u.role === "skeleton");
  assert.deepEqual(summons.map(square), ["E5", "E3"]);
  assert.notEqual(summons[0]!.id, summons[1]!.id);
  assert.notEqual(summons[0]!.slot, summons[1]!.slot);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen), []);
  assert.doesNotMatch(JSON.stringify(n.events), /"(hp|max|slot)":/);
});

test("a later spell can grant a new skeleton an extra action before its first regular turn", () => {
  const b = flank(unit("gold", "necromancer", 2, 3), unit("gold", "sorcerer", 5, 3, 2));
  b.fallen = [{ x: 4, y: 3 }];
  const n = resolve(b, hold(b));
  const skeleton = n.units.find(u => u.role === "skeleton")!;
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "raise", "cast", "move"]);
  assert.equal(actorIds(n).at(-1), skeleton.id);
  assert.equal(square(skeleton), "F5");
});

test("raised skeletons follow the same survivor and reserve rules as other followers", () => {
  const b = flank(unit("gold", "necromancer", 0, 2), unit("gold", "necromancer", 2, 3, 2));
  b.fallen = [{ x: 0, y: 1 }, { x: 1, y: 3 }];
  const n = resolve(b, hold(b));
  const skeletons = n.units.filter(u => u.role === "skeleton");
  assert.deepEqual(skeletons.map(square), ["A2", "B4"]);
  for (const u of skeletons) u.hp[0] = 9;
  const next = nextBattle(resolve(n, { ...hold(n), red: "withdraw" }));
  const banked = next.reserve.find(u => u.id === skeletons[0]!.id)!;
  const fixed = next.units.find(u => u.id === skeletons[1]!.id)!;
  assert.equal(banked.hp[0], profiles.skeleton.hp[0]);
  assert.equal(fixed.hp[0], 9);
  assert.equal(square(fixed), "A4");
  assert.ok(!place(next, "gold", fixed.id, null));
  assert.ok(!place(next, "gold", banked.id, { x: 1, y: 3 })); // The caster survived on B4.
  assert.ok(!place(next, "gold", banked.id, { x: 2, y: 3 }));
  assert.ok(place(next, "gold", banked.id, { x: 0, y: 2 }));
  assert.deepEqual(next.coins, { gold: b.coins.gold, red: b.coins.red + 1 });
});

test("mercenaries retreat even in company, but fight at exactly the courage threshold", () => {
  const mercenary = unit("gold", "mercenary", 0, 3);
  const b = flank(mercenary, unit("gold", "mercenary", 1, 6, 2), unit("red", "knight", 1, 3));
  mercenary.hp[0] = retreatHP.standard[0];
  const hit = resolve(b, hold(b));
  assert.deepEqual(hit.units.find(u => u.role === "knight")!.hp, afterHits(profiles.knight.hp, "mercenary"));
  mercenary.hp[0]--;
  assert.equal(resolve(b, hold(b)).reserve[0]?.id, mercenary.id);
});

test("only a lone elf retreats at low health, sharing the archer's contact and range rules", () => {
  const elf = unit("gold", "elf", 2, 3);
  elf.hp[1] = retreatHP.standard[1] - 1;
  const b = flank(elf, unit("red", "knight", 5, 3));
  assert.equal(resolve(b, hold(b)).units.find(u => u.id === elf.id)!.x, 1);
  b.units.push(unit("gold", "elf", 0, 5, 2));
  const hit = resolve(b, hold(b));
  assert.deepEqual(hit.units.find(u => u.role === "knight")!.hp, afterHits(profiles.knight.hp, "elf"));
  b.units.find(u => u.role === "knight")!.x = 3;
  assert.equal(resolve(b, hold(b)).units.find(u => u.id === elf.id)!.x, 1);
});

test("wolves run up to two steps, stop at contact and bite only when starting in reach", () => {
  for (const distance of [1, 2, 3, 4]) {
    const wolf = unit("gold", "wolf", 2, 3);
    const enemy = unit("red", "knight", 2 + distance, 3);
    const b = flank(wolf, enemy);
    const n = resolve(b, hold(b));
    const actions = n.events.filter(e => "actor" in e && e.actor.id === wolf.id);
    assert.deepEqual(actions.map(e => e.kind), distance === 1 ? ["hit"] : distance === 2 ? ["move"] : ["move", "move"]);
    assert.equal(n.units.find(u => u.id === wolf.id)!.x, 2 + Math.min(2, distance - 1));
    assert.deepEqual(n.units.find(u => u.id === enemy.id)!.hp, distance === 1 ? afterHits(enemy.hp, "wolf") : enemy.hp);
  }
});

test("a Wolf ignores banner priority on both steps and bites whichever enemy is closer", () => {
  const wolf = unit("gold", "wolf", 3, 3);
  const guard = unit("red", "guard", 6, 3, 2);
  const flag = unit("red", "flagbearer", 5, 6);
  const b = flank(wolf, guard, flag);
  const n = resolve(b, hold(b));
  const path = n.events.flatMap(e => e.kind === "move" && e.actor.id === wolf.id ? [square(e.to)] : []);
  assert.deepEqual(path, ["E4", "F4"]);

  guard.x = flag.x = 4;
  flag.y = 4;
  const bite = rules.wolf(wolf, b);
  assert.ok(bite.kind === "hit" && bite.target.id === guard.id);
  guard.x = 6;
  const biteFlag = rules.wolf(wolf, b);
  assert.ok(biteFlag.kind === "hit" && biteFlag.target.id === flag.id);
});

test("a Beast strikes once at contact, including after either of its two steps", () => {
  for (const distance of [1, 2, 3, 4]) {
    const beast = unit("gold", "beast", 2, 3);
    beast.hp.fill(retreatHP.beast);
    const enemy = unit("red", "knight", 2 + distance, 3);
    const b = flank(beast, enemy);
    const n = resolve(b, hold(b));
    const actions = n.events.filter(e => "actor" in e && e.actor.id === beast.id);
    const expected = Array(Math.min(distance - 1, 2)).fill("move");
    if (distance <= 3) expected.push("hit");
    assert.deepEqual(actions.map(e => e.kind), expected);
    assert.deepEqual(n.units.find(u => u.id === enemy.id)!.hp, distance <= 3 ? afterHits(enemy.hp, "beast") : enemy.hp);
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  }
});

test("a Beast checks for closer prey after sidestepping a pillar", () => {
  const beast = unit("gold", "beast", 2, 3);
  const closer = unit("red", "knight", 3, 5, 2);
  const b = flank(beast, unit("red", "knight", 4, 3), closer);
  b.pillars = [{ x: 3, y: 3 }];
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.flatMap(e => e.kind === "hit" && e.actor.id === beast.id
    ? [[square(e.actor), e.target.id]] : []), [["D5", closer.id]]);
});

test("a Beast below its threshold in any pool flees two steps even with prey beside it", () => {
  for (const channel of [0, 1, 2, 3]) {
    const beast = unit("gold", "beast", 3, 3);
    beast.hp[channel] = retreatHP.beast - 1;
    const b = position(unit("gold", "king", 0, 0), unit("red", "king", 4, 3), beast);
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "move", "move"]);
    assert.equal(square(n.units.find(u => u.id === beast.id)!), "B4");
    const gone = resolve(n, hold(n));
    assert.deepEqual(gone.events.map(e => e.kind), ["hold", "hold", "move", "withdraw"]);
    assert.equal(gone.reserve[0]?.id, beast.id);
  }
});

test("one coin hires one Beast and stays with its keeper through death and revival", () => {
  const red = unit("red", "king", 5, 3);
  const b = position(unit("gold", "king", 0, 0), red);
  const beast = buy(b, "gold", "beast")!;
  assert.equal(b.coins.gold, b.settings.startingCoins.gold - 1);
  assert.equal(b.reserve.length, 1);
  assert.deepEqual(beast.hp, profiles.beast.hp);
  assert.equal(beast.coin, undefined);
  assert.ok(place(b, "gold", beast.id, { x: 4, y: 3 }));
  beast.hp[0] = damage("king")[0];
  const died = resolve(b, { ...hold(b), red: beast });
  assert.deepEqual(died.fallen, [{ x: 4, y: 3, identity: { side: "gold", role: "beast" } }]);
  died.units.push(unit("gold", "priest", 3, 2));
  const revived = resolve(died, hold(died));
  const restored = revived.units.find(u => u.role === "beast")!;
  assert.deepEqual(restored.hp, Array(4).fill(revival.revivedHP));
  assert.equal(restored.coin, undefined);
  assert.equal(revived.fallen.length, 0);
});

test("a wolf checks the new square before its second step and sorcery grants another whole action", () => {
  const wolf = unit("gold", "wolf", 2, 3, 2);
  const b = flank(unit("gold", "sorcerer", 1, 3), wolf, unit("red", "knight", 8, 3));
  b.pillars = [{ x: 4, y: 3 }];
  const n = resolve(b, hold(b));
  const path = n.events.flatMap(e => e.kind === "move" && e.actor.id === wolf.id ? [square(e.to)] : []);
  // Red's knight closes on E5 between the bonus and regular activations.
  assert.equal(square(n.units.find(u => u.role === "knight")!), "H5");
  assert.deepEqual(path, ["D4", "E5", "F5", "G5"]);
});

test("a conversion replaces only the victim, without a body or an inherited activation", () => {
  const victim = unit("red", "knight", 4, 3);
  victim.hp[3] = damage("zombie")[3];
  victim.coin = true;
  const b = flank(unit("gold", "zombie", 3, 3), victim);
  b.fallen = [{ x: 4, y: 3 }];
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "convert"]);
  const convert = n.units.find(u => u.source === "converted")!;
  assert.deepEqual([convert.side, convert.role, square(convert)], ["gold", "zombie", "E4"]);
  assert.deepEqual(convert.hp, profiles.zombie.hp);
  assert.deepEqual(convert.hp, convert.max);
  assert.equal(convert.coin, true);
  assert.ok(actorIds(resolve(n, hold(n))).includes(convert.id));
  assert.deepEqual(n.fallen, b.fallen);
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen), n.fallen);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.doesNotMatch(JSON.stringify(n.events), /"(hp|max|slot|damage|coin)":/);
});

test("a Zombie cannot convert undead, machines, Fairies or Kings", () => {
  for (const role of ["zombie", "skeleton", "ghoul", "ghost", "fairy", "automaton", "catapult", "king"] as const) {
    const victim = unit("red", role, 4, 3);
    victim.hp[0] = damage("zombie")[0];
    const b = position(unit("gold", "king", 0, 0), unit("gold", "zombie", 3, 3), victim);
    if (role !== "king") b.units.push(unit("red", "king", 9, 6));
    const n = resolve(b, hold(b));
    assert.equal(n.events.at(-1)?.kind, role === "king" ? "kingFall" : "hit");
    assert.equal(n.units.filter(u => u.role === "zombie").length, 1);
    assert.equal(n.fallen.length, ["zombie", "ghoul", "king"].includes(role) ? 1 : 0);
    assert.equal(n.result?.reason, role === "king" ? "regicide" : undefined);
  }
});

test("a Fairy carries no coin and leaves existing remains untouched even on an area kill", () => {
  const b = flank(unit("red", "samurai", 5, 3));
  const fairy = buy(b, "gold", "fairy")!;
  assert.equal(fairy.coin, undefined);
  assert.ok(place(b, "gold", fairy.id, { x: 4, y: 3 }));
  fairy.hp[0] = damage("samurai")[0];
  fairy.coin = true; // A polymorphed coin carrier can still be in Fairy form.
  b.fallen = [{ x: 4, y: 3 }];
  b.first = "red";
  const n = resolve(b, hold(b));
  assert.ok(!n.units.some(u => u.id === fairy.id));
  assert.deepEqual(n.fallen, b.fallen);
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen), b.fallen);
});

test("a ghoul consumes exactly one body underfoot and cannot stack meals or leak stats", () => {
  const ghoul = unit("gold", "ghoul", 3, 3);
  ghoul.hp[0] = 1;
  const b = flank(ghoul);
  b.fallen = [{ x: 3, y: 3 }, { x: 3, y: 3 }];
  const fed = resolve(b, hold(b));
  const meal = fed.events[2]!;
  assert.equal(meal.kind, "devour");
  assert.match(describe(meal), /devoured a body at D4/);
  assert.doesNotMatch(JSON.stringify(meal), /"(hp|max|damage|slot|hitsTaken)":/);
  assert.deepEqual(fed.fallen, [{ x: 3, y: 3 }]);
  assert.deepEqual(fed.events.reduce(fallenAfter, b.fallen), fed.fallen);
  const full = fed.units.find(u => u.id === ghoul.id)!;
  assert.deepEqual(full.hp, Array(4).fill(FED_GHOUL_HP));
  assert.deepEqual(full.max, full.hp);
  assert.equal(wounded(full), false);
  assert.equal(ghoul.hp[0], 1);
  assert.equal(b.fallen.length, 2);
  const next = resolve(fed, hold(fed));
  assert.equal(next.events.at(-1)!.kind, "move");
  assert.deepEqual(next.fallen, fed.fallen);
  full.hp[1]--;
  const again = resolve(fed, hold(fed));
  assert.deepEqual(again.fallen, []);
  assert.deepEqual(again.units.find(u => u.id === ghoul.id)!.hp, Array(4).fill(FED_GHOUL_HP));
});

test("the first ghoul or necromancer to act gets the body, including on a sorcerer's bonus action", () => {
  const b = flank(unit("gold", "ghoul", 3, 3), unit("red", "necromancer", 5, 3));
  b.fallen = [{ x: 4, y: 3 }];
  const eaten = resolve(b, hold(b));
  assert.deepEqual(eaten.events.map(e => e.kind), ["hold", "hold", "devour", "move"]);
  assert.deepEqual(eaten.fallen, []);
  const raised = resolve({ ...b, first: "red" }, hold(b));
  assert.deepEqual(raised.events.map(e => e.kind), ["hold", "hold", "raise", "hit"]);
  assert.deepEqual(raised.units.find(u => u.role === "skeleton")!.hp, afterHits(profiles.skeleton.hp, "ghoul"));
  const caster = unit("gold", "sorcerer", 2, 3);
  const bonus = flank(caster, unit("gold", "ghoul", 3, 3, 2), unit("red", "necromancer", 5, 3));
  bonus.fallen = b.fallen;
  const cast = resolve(bonus, hold(bonus));
  assert.deepEqual(cast.events.map(e => e.kind), ["hold", "hold", "cast", "devour", "move", "move"]);
});

test("a ghoul seeks open bodies but fights at contact instead of chasing a distant one", () => {
  const b = flank(unit("gold", "ghoul", 3, 3), unit("red", "guard", 4, 3));
  b.fallen = [{ x: 4, y: 3 }, { x: 3, y: 2 }, { x: -1, y: 3 }, { x: 3, y: 6 }];
  b.pillars.push({ x: 3, y: 2 });
  const fight = resolve(b, hold(b));
  assert.equal(fight.events[2]!.kind, "hit");
  assert.deepEqual(fight.fallen, b.fallen);
  b.units.find(u => u.role === "guard")!.x = 7;
  b.fallen.shift();
  const hunt = resolve(b, hold(b));
  assert.equal(square(hunt.units.find(u => u.role === "ghoul")!), "D5");
});

test("the guard rule chooses its own rest state without changing the field", () => {
  const guard = unit("gold", "guard", 2, 3);
  const b = flank(guard);
  const before = structuredClone(b);
  const step = rules.guard(guard, b);
  assert.equal(step.kind, "move");
  assert.deepEqual(step.nextState, { guardResting: true });
  assert.deepEqual(b, before);

  guard.roleState = step.nextState;
  assert.deepEqual(rules.guard(guard, b), { kind: "hold", nextState: { guardResting: false } });
  b.units.push(unit("red", "knight", 3, 3));
  const strike = rules.guard(guard, b);
  assert.equal(strike.kind, "hit");
  assert.deepEqual(strike.nextState, { guardResting: false });
  assert.equal(guard.roleState?.guardResting, true);
});

test("an Ogre shoves a surviving king diagonally and replay uses the new square", () => {
  const red = unit("red", "king", 5, 4);
  const b = position(unit("gold", "king", 0, 0), red);
  const ogre = buy(b, "gold", "ogre")!;
  assert.deepEqual(ogre.hp, profiles.ogre.hp);
  assert.ok(place(b, "gold", ogre.id, { x: 4, y: 3 }));

  const n = resolve(b, hold(b));
  const hit = n.events.at(-1);
  assert.ok(hit?.kind === "hit");
  assert.deepEqual(hit.pushedTo, { x: 6, y: 5 });
  assert.match(describe(hit), /shoved it to G6/);
  assert.equal(square(king(n.units, "red")!), "G6");
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "ogre"));
  assert.ok(!legal(n, "red", { x: 4, y: 3 }));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("Ogre hits deal damage through a blocked shove and lethal hits leave the body at impact", () => {
  for (const obstruction of ["edge", "pillar", "piece", "lethal"] as const) {
    const red = unit("red", "king", obstruction === "edge" ? 9 : 5, 3);
    const ogre = unit("gold", "ogre", red.x - 1, red.y);
    const b = position(unit("gold", "king", 0, 0), red, ogre);
    const back = { x: red.x + 1, y: red.y };
    if (obstruction === "pillar") b.pillars.push(back);
    if (obstruction === "piece") b.units.push(unit("gold", "healer", back.x, back.y, 2));
    if (obstruction === "lethal") red.hp[1] = damage("ogre")[1];
    const n = resolve(b, hold(b));
    const hit = n.events[2];
    assert.ok(hit?.kind === "hit");
    assert.equal(hit.pushedTo, undefined);
    if (obstruction === "lethal") {
      assert.deepEqual(n.fallen.map(publicCell), [{ x: red.x, y: red.y }]);
      assert.equal(n.result?.reason, "regicide");
    } else {
      assert.equal(square(king(n.units, "red")!), square(red));
      assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "ogre"));
    }
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  }
});

test("an Ogre damages a Ghost without shoving it into the open square behind it", () => {
  const ghost = unit("red", "ghost", 4, 3);
  const b = flank(unit("gold", "ogre", 3, 3), ghost);
  const n = resolve(b, hold(b));
  const hit = n.events[2]!;
  assert.ok(hit.kind === "hit" && !hit.pushedTo);
  const hurt = n.units.find(u => u.id === ghost.id)!;
  assert.equal(square(hit.target), "E4");
  assert.equal(hurt.hp[1], ghost.hp[1] - damage("ogre")[1]);
});

test("a Squire's prompted Ogre strike can shove before the Ogre takes its own step", () => {
  const red = unit("red", "king", 5, 3);
  const ogre = unit("gold", "ogre", 4, 3, 2);
  const b = position(unit("gold", "king", 0, 0), red, unit("gold", "squire", 3, 3), ogre);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "equip", "hit", "move"]);
  assert.equal(square(king(n.units, "red")!), "G4");
  assert.equal(square(n.units.find(u => u.id === ogre.id)!), "F4");
});

test("a purchased Automaton rests between moves but can strike immediately", () => {
  const b = flank();
  const automaton = buy(b, "gold", "automaton")!;
  assert.deepEqual(automaton.hp, profiles.automaton.hp);
  assert.ok(place(b, "gold", automaton.id, { x: 4, y: 3 }));
  const moved = resolve(b, hold(b));
  assert.equal(square(moved.units[2]!), "F5");
  const rested = resolve(moved, hold(moved));
  assert.equal(square(rested.units[2]!), "F5");
  assert.equal(square(resolve(rested, hold(rested)).units[2]!), "G6");

  const knight = unit("red", "knight", 6, 4);
  moved.first = "gold";
  moved.units.push(knight);
  const fought = resolve(moved, hold(moved));
  assert.deepEqual(fought.units.find(u => u.id === knight.id)!.hp, afterHits(profiles.knight.hp, "automaton"));
});

test("Healers and Shamans pass over a damaged Automaton for a wounded Knight", () => {
  for (const role of ["healer", "shaman"] as const) {
    const caster = unit("gold", role, 3, 3);
    const machine = unit("gold", "automaton", 4, 3, 2);
    const knight = unit("gold", "knight", 4, 4, 3);
    machine.hp[0] = 95;
    knight.hp[0] = 100;
    const heal = rules[role](caster, flank(caster, machine, knight));
    assert.ok(heal.kind === "heal" && heal.target.id === knight.id);

    const alone = flank(caster, machine);
    const n = resolve(alone, hold(alone));
    assert.equal(n.events[2]?.kind, "move"); // Escort the king instead.
    assert.deepEqual(n.units.find(u => u.id === caster.id)!.hp, caster.hp);
    assert.deepEqual(n.units.find(u => u.id === machine.id)!.hp, machine.hp);
  }
});

test("Squires and Sorcerers can each give an Automaton a second strike", () => {
  for (const role of ["squire", "sorcerer"] as const) {
    const machine = unit("gold", "automaton", 3, 3, 2);
    const b = flank(unit("gold", role, 2, 3), machine, unit("red", "knight", 4, 3));
    const n = resolve(b, hold(b));
    const action = n.events[2];
    assert.ok(action?.kind === (role === "squire" ? "equip" : "cast"));
    assert.equal(action.target.id, machine.id);
    assert.deepEqual(actorIds(n).slice(3), [machine.id, "red1", machine.id]);
    assert.deepEqual(n.events.slice(3).map(e => e.kind), ["hit", "hit", "hit"]);
    const hitMachine = n.units.find(u => u.id === machine.id)!;
    assert.equal(hitMachine.armour, undefined);
    assert.equal(hitMachine.hp[0], machine.hp[0] - damage("knight")[0] + (role === "squire" ? SQUIRE_ARMOUR : 0));
  }
});

test("a Wizard can start a lightning chain on an Automaton", () => {
  const machine = unit("red", "automaton", 4, 3);
  const guard = unit("red", "guard", 5, 3, 2);
  const b = flank(unit("gold", "wizard", 2, 3), machine, guard);
  const n = resolve(b, hold(b));
  assert.equal(n.events[2]?.kind, "lightning");
  assert.equal(n.units.find(u => u.id === machine.id)!.hp[3], machine.hp[3] - damage("wizard")[3]);
  assert.equal(n.units.find(u => u.id === guard.id)!.hp[3], guard.hp[3] - damage("wizard")[3]);
});

test("lightning passes through an Automaton at normal damage and wrecks leave no cadaver or coin", () => {
  const wizard = unit("gold", "wizard", 2, 3);
  const knight = unit("red", "knight", 4, 3);
  const automaton = unit("red", "automaton", 5, 3, 2);
  const guard = unit("red", "guard", 6, 3, 3);
  const b = flank(wizard, knight, automaton, guard);
  b.fallen = [{ x: 5, y: 3 }];
  const first = resolve(b, hold(b));
  assert.equal(first.units.find(u => u.id === automaton.id)!.hp[3], automaton.hp[3] - damage("wizard")[3]);
  assert.equal(first.units.find(u => u.id === guard.id)!.hp[3], guard.hp[3] - damage("wizard")[3]);

  automaton.hp[3] = damage("wizard")[3];
  automaton.coin = true;
  const wreck = resolve(b, hold(b));
  assert.ok(!wreck.units.some(u => u.id === automaton.id));
  assert.deepEqual(wreck.fallen, b.fallen);
  assert.equal(wreck.units.find(u => u.id === guard.id)!.hp[3], guard.hp[3] - damage("wizard")[3]);
  assert.deepEqual(wreck.events.reduce(fallenAfter, b.fallen), b.fallen);
});

test("a guard waits between steps, can strike immediately and retreats at mercenary thresholds", () => {
  const guard = unit("gold", "guard", 1, 3);
  const b = position(unit("gold", "king", 0, 0), unit("red", "king", 4, 3), guard);
  let current = b;
  const actions = [];
  for (let i = 0; i < 5; i++) {
    current = resolve(current, hold(current));
    actions.push(current.events.at(-1)!.kind);
  }
  assert.deepEqual(actions, ["move", "hold", "move", "hit", "hit"]);
  assert.deepEqual(king(current.units, "red")!.hp, afterHits(profiles.king.hp, "guard", "guard"));
  guard.hp[0] = retreatHP.standard[0] - 1;
  const home = resolve(b, hold(b));
  assert.equal(square(home.units.find(u => u.id === guard.id)!), "A4");
  const gone = resolve(home, hold(home));
  assert.equal(gone.reserve[0]!.id, guard.id);
  const next = nextBattle(resolve(afterProgress(gone), { ...hold(gone), gold: "withdraw" }));
  assert.deepEqual(next.reserve.find(u => u.id === guard.id)!.hp, profiles.guard.hp);
});

test("a guard's slow steps follow activations, including a sorcerer's extra action", () => {
  const b = flank(unit("gold", "sorcerer", 1, 3), unit("gold", "guard", 2, 3, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "cast", "move", "hold"]);
  assert.equal(n.units.find(u => u.role === "guard")!.x, 3);
  assert.doesNotMatch(JSON.stringify(n.events), /guardResting|roleState|nextState/);
  assert.deepEqual(resolve(b, hold(b)), n);
});

test("a new battle preserves a survivor's rest and clears a returning guard's rest", () => {
  const rear = unit("gold", "guard", 1, 2);
  rear.hp[0] = retreatHP.standard[0] - 1;
  const front = unit("gold", "guard", 3, 4, 2);
  const b = flank(rear, front);
  const moved = resolve(b, hold(b));
  const end = resolve(afterProgress(moved), { ...hold(moved), red: "withdraw" });
  const next = nextBattle(end);
  assert.equal(next.units.find(u => u.id === front.id)!.roleState?.guardResting, true);
  assert.equal(next.reserve.find(u => u.id === rear.id)!.roleState, undefined);
  assert.equal(end.reserve.find(u => u.id === rear.id)!.roleState?.guardResting, true);
});

test("low Pikemen retreat even when they could strike from two squares away", () => {
  const pikes = unit("gold", "pikemen", 2, 3);
  const b = flank(pikes, unit("red", "monk", 4, 3));
  pikes.hp = [...retreatHP.standard];
  assert.equal(rules.pikemen(pikes, b).kind, "hit");
  for (const i of [0, 1, 2, 3] as const) {
    pikes.hp[i]--;
    assert.deepEqual(rules.pikemen(pikes, b), { kind: "move", to: { x: 1, y: 3 } });
    pikes.hp[i]++;
  }
  pikes.x = 0;
  pikes.hp[0]--;
  assert.equal(rules.pikemen(pikes, b).kind, "withdraw");
});

test("pikemen strike at one or two squares, including diagonally over an ally, and advance from three", () => {
  for (const distance of [1, 2, 3]) {
    const pikes = unit("gold", "pikemen", 2, 2);
    const b = position(unit("gold", "king", 0, 0), unit("red", "king", 2 + distance, 2 + distance), pikes);
    if (distance === 2) b.units.push(unit("gold", "guard", 3, 3, 2));
    const n = resolve(b, hold(b));
    const event = n.events[2]!;
    if (distance === 3) {
      assert.ok(event.kind === "move");
      assert.equal(square(event.to), "D4");
    } else {
      assert.ok(event.kind === "hit");
      assert.equal(event.target.role, "king");
      assert.equal(square(n.units.find(u => u.id === pikes.id)!), "C3");
      if (distance === 1) assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "pikemen"));
    }
  }
});

test("a Barbarian follows the opposite retreat path, even sideways beside an enemy", () => {
  for (const side of ["gold", "red"] as const) {
    const forward = side === "gold" ? 1 : -1;
    const actor = unit(side, "barbarian", 4, 3);
    actor.hp[0] = 1;
    const enemy = unit(other(side), "knight", 4 - forward, 3);
    const b = flank(actor, enemy);
    const direct = { x: 4 + forward, y: 3 };
    for (const cell of [direct, { ...direct, y: 3 + forward }, { ...direct, y: 3 - forward },
      { x: 4, y: 3 + forward }, { x: 4, y: 3 - forward }]) {
      const action = rules.barbarian(actor, b);
      assert.deepEqual(action, retreat({ ...actor, side: other(side) }, b));
      assert.deepEqual(action, { kind: "move", to: cell });
      b.pillars.push(cell);
    }
    // All five routes are blocked. The closest enemy beats a diagonal one.
    b.units.push(unit(other(side), "guard", 4 - forward, 2, 2));
    const hit = rules.barbarian(actor, b);
    assert.ok(hit.kind === "hit" && hit.target.id === enemy.id);
    b.units = b.units.filter(u => u.role !== "guard" && u.role !== "knight");
    assert.deepEqual(rules.barbarian(actor, b), { kind: "hold" });
  }
});

test("arrival at either far edge immediately restores full Berserker health and preserves identity", () => {
  for (const side of ["gold", "red"] as const) {
    const edge = side === "gold" ? 13 : 0;
    const actor = unit(side, "barbarian", edge ? 12 : 1, 2);
    assert.deepEqual(actor.hp, profiles.barbarian.hp);
    actor.hp = [1,2,3,4];
    actor.max = [70,75,60,50];
    actor.armour = [3,1];
    const b = flank(actor);
    b.settings = { ...b.settings, width: 14 };
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "move", "transform"]);
    const promoted = n.units.find(u => u.id === actor.id)!;
    assert.equal(promoted.x, edge);
    assert.equal(promoted.role, "berserker");
    assert.equal(promoted.slot, actor.slot);
    assert.deepEqual(promoted.armour, [3,1]);
    assert.deepEqual(promoted.hp, profiles.berserker.hp);
    assert.deepEqual(promoted.max, promoted.hp);
    assert.notEqual(promoted.hp, promoted.max);
    assert.equal(actor.role, "barbarian");
    assert.match(describe(n.events[3]!), /became a Berserker/);
    assert.doesNotMatch(JSON.stringify(n.events), /"(hp|max|armour|slot)":/);
  }
});

test("a field shift can bring a Barbarian to the edge and a banked Berserker keeps its form", () => {
  const marcher = unit("red", "barbarian", 1, 3);
  const veteran = unit("gold", "berserker", 0, 2);
  marcher.hp[1] = veteran.hp[1] = 1;
  const b = flank(marcher, veteran);
  const end = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(end.events.map(e => e.kind), ["hold", "withdraw", "shift", "transform"]);
  const next = nextBattle(end);
  const survivor = next.units.find(u => u.id === marcher.id)!;
  assert.deepEqual([survivor.role, survivor.x, survivor.source], ["berserker", 0, "survivor"]);
  assert.deepEqual(survivor.hp, profiles.berserker.hp);
  const returned = next.reserve.find(u => u.id === veteran.id)!;
  assert.equal(returned.role, "berserker");
  assert.deepEqual(returned.hp, survivor.hp);
  assert.ok(place(next, "gold", returned.id, { x: 0, y: 1 }));
});

test("a Sorcerer's extra march transforms the same piece before its ordinary slot", () => {
  const actor = unit("gold", "barbarian", 8, 5, 2);
  const b = flank(unit("gold", "sorcerer", 7, 5), actor);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "cast", "move", "transform", "hit", "hit", "move"]);
  assert.deepEqual(actorIds(n).slice(3), Array(5).fill(actor.id));
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "berserker", "berserker"));
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen), []);
});

test("a Berserker retargets after a kill, then steps onto the last cleared square", () => {
  const fighter = unit("gold", "berserker", 3, 3);
  const first = unit("red", "guard", 4, 3);
  const second = unit("red", "knight", 4, 4, 2);
  first.hp[0] = damage("berserker")[0];
  second.hp[1] = damage("berserker")[1];
  const b = flank(fighter, first, second);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "hit", "hit", "move"]);
  assert.deepEqual(n.fallen.map(publicCell), [{ x: 4, y: 3 }, { x: 4, y: 4 }]);
  assert.deepEqual(n.events.reduce(fallenAfter, []), n.fallen.map(publicCell));
  assert.equal(square(n.units.find(u => u.id === fighter.id)!), "E5");

  second.x = 5; // Out of reach even if the first hit kills.
  const one = resolve(b, hold(b));
  assert.deepEqual(one.events.slice(2, 4).map(e => e.kind), ["hit", "move"]);
  assert.equal(square(one.units.find(u => u.id === fighter.id)!), "E4");
});

test("a Berserker breaks a fresh suit on the first hit and deals full damage on the second", () => {
  const b = flank(unit("gold", "berserker", 8, 6));
  king(b.units, "red")!.armour = freshSuit();
  const n = resolve(b, hold(b));
  const target = king(n.units, "red")!;
  // The first hit breaks the suit. Its unused contusion protection is lost.
  const [cut, , fire, shock] = damage("berserker");
  assert.deepEqual(target.hp, afterHits(profiles.king.hp, [cut - SQUIRE_ARMOUR, 0, fire, shock], "berserker"));
  assert.equal(target.armour, undefined);
});

test("a Berserker walks into reach and finishes its step after either lethal blow to a king", () => {
  const b = flank(unit("gold", "berserker", 7, 6));
  const next = resolve(b, hold(b));
  assert.deepEqual(next.events.map(e => e.kind), ["hold", "hold", "move"]);
  for (const hits of [1, 2]) {
    king(next.units, "red")!.hp[0] = hits * damage("berserker")[0];
    const n = resolve(next, hold(next));
    assert.equal(n.result?.reason, "regicide");
    assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", ...Array(hits).fill("hit"), "kingFall", "move"]);
  }
});

test("the Monk closes on the closest enemy, strikes at contact and retreats when wounded", () => {
  const b = flank(unit("red", "knight", 6, 3), unit("red", "flagbearer", 4, 6, 2));
  const monk = buy(b, "gold", "monk")!;
  assert.deepEqual(monk.hp, profiles.monk.hp);
  assert.ok(place(b, "gold", monk.id, { x: 4, y: 3 }));
  const knight = b.units.find(u => u.role === "knight")!;
  assert.deepEqual(rules.monk(monk, b), { kind: "move", to: { x: 5, y: 3 } });
  knight.x = 5;
  knight.y = 4;
  const next = resolve(b, hold(b));
  assert.deepEqual(next.units.find(u => u.id === knight.id)!.hp, afterHits(profiles.knight.hp, "monk"));
  assert.equal(square(next.units.find(u => u.id === monk.id)!), "E4");

  monk.hp[2] = retreatHP.standard[2] - 1;
  assert.deepEqual(rules.monk(monk, b), { kind: "move", to: { x: 3, y: 3 } });
  monk.x = 0;
  const fled = resolve(b, hold(b));
  assert.ok(fled.reserve.some(u => u.id === monk.id));
});

test("Squires and Wizards retreat before acting, while Sorcerers wait until below half of any starting pool", () => {
  for (const [role, action] of [["squire", "equip"], ["wizard", "lightning"], ["sorcerer", "cast"]] as const) {
    const actor = unit("gold", role, 3, 3);
    const b = flank(actor, unit("gold", "knight", 3, 4, 2), unit("red", "knight", 4, 3));
    assert.equal(rules[role](actor, b).kind, action);
    actor.hp = role === "sorcerer" ? [...retreatHP.sorcerer] : [...retreatHP.standard];
    assert.equal(rules[role](actor, b).kind, action);
    for (const channel of [0, 1, 2, 3] as const) {
      actor.hp[channel]--;
      assert.deepEqual(rules[role](actor, b), { kind: "move", to: { x: 2, y: 3 } }, role);
      actor.hp[channel]++;
    }
    actor.hp[0]--;
    actor.x = 0;
    assert.equal(rules[role](actor, b).kind, "withdraw");
  }
});

test("a low Amazon throws at the worst wound only when safe and retreats instead of pursuing", () => {
  const amazon = unit("gold", "amazon", 4, 3);
  const prey = unit("red", "knight", 6, 5);
  prey.hp[0] = 10;
  const support = unit("red", "healer", 5, 4, 2);
  const b = flank(amazon, prey, support, unit("gold", "archer", 4, 2, 2));
  amazon.hp = [...retreatHP.standard];
  assert.deepEqual(rules.amazon(amazon, b), { kind: "hit", target: prey });
  for (const channel of [0, 1, 2, 3] as const) {
    amazon.hp[channel]--;
    assert.deepEqual(rules.amazon(amazon, b), { kind: "move", to: { x: 3, y: 3 } });
    amazon.hp[channel]++;
  }
  amazon.hp[1]--;
  support.x = 6;
  assert.deepEqual(rules.amazon(amazon, b), { kind: "hit", target: prey });
  support.x = prey.x = 7;
  assert.deepEqual(rules.amazon(amazon, b), { kind: "move", to: { x: 3, y: 3 } });
  amazon.x = 0;
  assert.equal(rules.amazon(amazon, b).kind, "withdraw");
});

test("a low Amazon checks every ranged threat including diagonals before throwing", () => {
  const amazon = unit("gold", "amazon", 4, 3);
  amazon.hp[2] = retreatHP.standard[2] - 1;
  const prey = unit("red", "monk", 6, 3);
  prey.hp[0] = 1;
  for (const role of ["elf", "archer", "amazon", "wizard", "pikemen"] as const) {
    const range = role === "elf" || role === "archer" ? 3 : 2;
    const threat = unit("red", role, 4 + range, 3 - range, 2);
    const b = flank(amazon, prey, threat);
    assert.deepEqual(rules.amazon(amazon, b), { kind: "move", to: { x: 3, y: 3 } }, role);
    threat.x++;
    assert.deepEqual(rules.amazon(amazon, b), { kind: "hit", target: prey }, role);
  }
});

test("the Amazon hunts the worst wound within two squares and approaches the closest enemy otherwise", () => {
  const amazon = unit("gold", "amazon", 4, 3);
  const banner = unit("red", "flagbearer", 5, 3);
  const prey = unit("red", "knight", 6, 5, 2);
  const distant = unit("red", "elf", 7, 3, 3);
  const ally = unit("gold", "knight", 4, 4, 2);
  const b = flank(amazon, banner, prey, distant, ally);
  assert.deepEqual(rules.amazon(amazon, b), { kind: "hit", target: banner });
  banner.hp[1] = Math.ceil(banner.max[1] / 2);
  prey.hp[0] = Math.floor(prey.max[0] * 0.4);
  distant.hp[0] = ally.hp[0] = 1;
  assert.deepEqual(rules.amazon(amazon, b), { kind: "hit", target: prey });
  prey.x = 7;
  banner.x = 7;
  distant.x = 4;
  distant.y = 0;
  assert.deepEqual(rules.amazon(amazon, b), { kind: "move", to: { x: 5, y: 3 } }); // Equal range, earlier slot.
  distant.x = 3;
  amazon.x = 3;
  banner.x = 6;
  banner.y = 4;
  assert.deepEqual(rules.amazon(amazon, b), { kind: "move", to: { x: 3, y: 2 } }); // Closest is no longer the banner.
});

test("a Witch walks toward the nearest engaged ally before casting, ignoring a closer idle ally", () => {
  const witch = unit("gold", "witch", 2, 3);
  assert.deepEqual(witch.hp, profiles.witch.hp);
  const idle = unit("gold", "healer", 2, 2, 2);
  const ally = unit("gold", "guard", 4, 3, 3);
  const enemy = unit("red", "knight", 5, 3);
  const b = flank(witch, idle, ally, enemy, unit("gold", "monk", 2, 6, 4),
    unit("red", "wolf", 3, 6, 2), unit("red", "ghost", 1, 2, 3));
  const step = rules.witch(witch, b);
  assert.deepEqual(step, { kind: "move", to: { x: 3, y: 3 } });
  witch.x = 3;
  assert.deepEqual(rules.witch(witch, b), { kind: "polymorph", ally, enemy });
});

test("a Witch needs both links, accepts diagonals and chooses the enemy closest to her ally", () => {
  const witch = unit("gold", "witch", 2, 2);
  const ally = unit("gold", "wolf", 3, 3, 2);
  const diagonal = unit("red", "guard", 4, 4);
  const b = flank(witch, ally, diagonal);
  assert.deepEqual(rules.witch(witch, b), { kind: "polymorph", ally, enemy: diagonal });
  const closer = unit("red", "archer", 4, 3, 2);
  b.units.push(closer);
  diagonal.y = 2; // Nearer to the Witch, but farther from the Wolf.
  assert.deepEqual(rules.witch(witch, b), { kind: "polymorph", ally, enemy: closer });
  closer.x = 5;
  diagonal.x = 1;
  assert.equal(rules.witch(witch, b).kind, "hold");
});

test("without a fight the Witch escorts the closest eligible ally or retreats if none remain", () => {
  const witch = unit("gold", "witch", 3, 3);
  const b = flank(witch, unit("gold", "ghost", 3, 2, 2), unit("red", "wolf", 2, 4));
  assert.deepEqual(rules.witch(witch, b), { kind: "move", to: { x: 2, y: 3 } });
  const ally = unit("gold", "knight", 5, 3, 3);
  b.units.push(ally, unit("gold", "monk", 3, 6, 4));
  assert.deepEqual(rules.witch(witch, b), { kind: "move", to: { x: 4, y: 3 } });
  ally.x = 4;
  assert.equal(rules.witch(witch, b).kind, "hold");
  witch.x = 0;
  assert.equal(rules.witch(witch, flank(witch)).kind, "withdraw");
});

test("low health takes priority over an available polymorph, in every damage channel", () => {
  const witch = unit("gold", "witch", 2, 3);
  const b = flank(witch, unit("gold", "monk", 3, 3, 2), unit("red", "knight", 4, 3));
  witch.hp = [...retreatHP.standard];
  assert.equal(rules.witch(witch, b).kind, "polymorph");
  for (const channel of [0, 1, 2, 3] as const) {
    witch.hp[channel]--;
    assert.deepEqual(rules.witch(witch, b), { kind: "move", to: { x: 1, y: 3 } });
    witch.hp[channel]++;
  }
  witch.x = 0;
  witch.hp[0]--;
  assert.equal(resolve(b, hold(b)).reserve[0]?.id, witch.id);
});

test("a Witch can reverse the same exchange on her next activation without a cooldown", () => {
  const witch = unit("gold", "witch", 2, 3);
  const ally = unit("gold", "guard", 3, 3, 2);
  const enemy = unit("red", "knight", 4, 3);
  const b = flank(witch, ally, enemy);
  const first = resolve(b, hold(b));
  const second = resolve(first, hold(first));
  for (const [battle, role] of [[first, "knight"], [second, "guard"]] as const) {
    assert.equal(battle.events.filter(e => e.kind === "polymorph").length, 1);
    assert.equal(battle.units.find(u => u.id === ally.id)!.role, role);
    assert.equal(battle.units.find(u => u.id === witch.id)!.roleState, undefined);
  }
});

test("polymorph swaps roles and remaining armour before pending actions, keeping each piece's health", () => {
  const witch = unit("gold", "witch", 3, 3);
  const ally = unit("gold", "guard", 2, 3, 3);
  ally.hp = [100, 80, 50, 60];
  ally.max[0] = 199;
  ally.roleState = { guardResting: true };
  ally.armour = [5, 9];
  const enemy = unit("red", "witch", 1, 3, 2);
  enemy.hp[3] = 122;
  enemy.asleep = true;
  const b = flank(witch, ally, enemy);
  const n = resolve(b, hold(b));
  const cast = n.events[2]!;
  assert.ok(cast.kind === "polymorph");
  assert.equal(square(cast.actor), "D4");
  assert.deepEqual([cast.ally.id, cast.enemy.id], [ally.id, enemy.id]);
  assert.match(describe(cast), /guard at C4 and the witch at B4/);
  assert.doesNotMatch(JSON.stringify(cast), /hp|max|roleState|armour/);
  const changed = n.units.find(u => u.id === ally.id)!;
  assert.equal(changed.role, "witch");
  assert.equal(changed.roleState, undefined);
  assert.equal(changed.armour, undefined);
  assert.deepEqual(changed.hp, ally.hp);
  assert.deepEqual(changed.max, ally.max);
  const guard = n.units.find(u => u.id === enemy.id)!;
  assert.equal(guard.role, "guard");
  assert.deepEqual(guard.armour, [5, 9]);
  assert.equal(guard.roleState, undefined);
  assert.equal(guard.asleep, undefined);
  assert.deepEqual(guard.hp, enemy.hp);
  assert.deepEqual(guard.max, enemy.max);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.deepEqual(n.fallen, []);
});

test("polymorph exchanges two worn suits even between identical races", () => {
  const witch = unit("gold", "witch", 2, 2);
  const ally = unit("gold", "knight", 2, 3, 2);
  const enemy = unit("red", "knight", 3, 4);
  ally.asleep = enemy.asleep = true;
  ally.armour = [2, 16];
  enemy.armour = [18, 1];
  const b = flank(witch, ally, enemy);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.units.find(u => u.id === ally.id)!.armour, [18, 1]);
  assert.deepEqual(n.units.find(u => u.id === enemy.id)!.armour, [2, 16]);
});

test("polymorph wakes an immune new form immediately without spending its pending action", () => {
  for (const role of ["zombie", "skeleton", "automaton", "fairy"] as const) {
    const witch = unit("gold", "witch", 2, 2);
    const sleeper = unit("red", "knight", 3, 4);
    sleeper.asleep = true;
    sleeper.armour = [12, 7];
    sleeper.coin = true;
    const b = flank(witch, unit("gold", role, 2, 3, 2), sleeper);
    const n = resolve(b, hold(b));
    const wake = n.events[3]!;
    assert.ok(wake.kind === "wake" && wake.cause === "polymorph");
    assert.doesNotMatch(describe(wake), /missed/);
    assert.equal(n.events[4]?.kind, role === "fairy" ? "sleep" : "hit");
    const changed = n.units.find(u => u.id === sleeper.id)!;
    assert.equal(changed.role, role);
    assert.equal(changed.asleep, undefined);
    assert.equal(changed.coin, true);
    assert.equal(changed.armour, undefined);
    if (role === "fairy") {
      assert.deepEqual(n.units.find(u => u.role === "knight")!.armour, [12, 7]);
      assert.deepEqual(changed.hp, sleeper.hp);
    }
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
    assert.deepEqual(resolve(b, hold(b)), n);
  }
});

test("turning a sleeping host into an Automaton immediately ejects the Ghost and restores allegiance", () => {
  const witch = unit("gold", "witch", 3, 3);
  const host = unit("red", "knight", 3, 4, 2);
  const ghost = unit("gold", "ghost", 1, 4, 2);
  host.side = ghost.side;
  host.possession = { ghost };
  host.asleep = true;
  const b = flank(witch, host, unit("red", "automaton", 3, 5));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2, 5).map(e => e.kind), ["polymorph", "wake", "eject"]);
  const freed = n.units.find(u => u.id === host.id)!;
  assert.equal(freed.side, "red");
  assert.equal(freed.role, "automaton");
  assert.equal(freed.possession, undefined);
  assert.equal(freed.asleep, undefined);
  assert.ok(n.units.some(u => u.id === ghost.id));
  assert.equal(n.events.filter(e => e.kind === "eject").length, 1);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.deepEqual(resolve(b, hold(b)), n);
});

test("Witches break ties on both sides by roster slot, including other Witches", () => {
  const witch = unit("gold", "witch", 3, 3);
  const ally = unit("gold", "witch", 4, 3, 2);
  const enemy = unit("red", "witch", 4, 2);
  const b = flank(witch, ally, unit("gold", "guard", 3, 4, 3),
    enemy, unit("red", "wolf", 4, 4, 2));
  const cast = rules.witch(witch, b);
  assert.deepEqual(cast, { kind: "polymorph", ally, enemy });
  assert.deepEqual(rules.witch(witch, { ...b, units: b.units.toReversed() }), cast);
});

test("Sorcerer bonuses let a Witch close and cast, reverse a swap or spend sleep", () => {
  const mage = unit("gold", "sorcerer", 1, 3);
  const witch = unit("gold", "witch", 2, 3, 2);
  const b = flank(mage, witch, unit("gold", "guard", 4, 3, 3), unit("red", "knight", 5, 3));
  const actions = () => resolve(b, hold(b)).events.slice(2).map(e => e.kind);
  assert.deepEqual(actions(), ["cast", "move", "hit", "polymorph", "hit"]);
  witch.x = 3;
  assert.deepEqual(actions(), ["cast", "polymorph", "hit", "polymorph", "hit"]);
  witch.asleep = true;
  assert.deepEqual(actions(), ["cast", "wake", "hit", "polymorph", "hit"]);
});

test("a Fairy can sleep a King and still pursues the nearest eligible enemy", () => {
  const fairy = unit("gold", "fairy", 3, 3);
  const b = position(unit("gold", "king", 0, 0), unit("red", "king", 3, 2), fairy);
  const sleeping = resolve(b, hold(b));
  assert.deepEqual(sleeping.events.map(e => e.kind), ["hold", "hold", "sleep"]);
  assert.equal(king(sleeping.units, "red")?.asleep, true);
  const again = resolve(sleeping, hold(sleeping));
  assert.deepEqual(again.events.map(e => e.kind), ["wake", "hold", "hold"]);
  assert.equal(king(again.units, "red")?.asleep, undefined);
  assert.equal(king(again.units, "red")?.sleepResistant, true);
  const next = resolve(again, hold(again));
  assert.deepEqual(next.events.map(e => e.kind), ["hold", "hold", "sleep"]);
  assert.equal(king(next.units, "red")?.asleep, true);
  king(b.units, "red")!.x = 9;
  const guard = unit("red", "guard", 5, 3);
  b.units.push(guard, unit("red", "flagbearer", 3, 6, 2));
  const n = resolve(b, hold(b));
  const step = n.events[2];
  assert.ok(step?.kind === "move" && step.actor.id === fairy.id);
  assert.deepEqual(step.to, { x: 4, y: 3 });
  assert.ok(!n.events.some(e => e.kind === "sleep"));

  guard.x = 4;
  guard.y = 4;
  const cast = resolve(b, hold(b));
  const spell = cast.events[2];
  assert.ok(spell?.kind === "sleep" && spell.target.id === guard.id);
  assert.equal(cast.events[3]?.kind, "wake");
  assert.deepEqual(cast.units.find(u => u.id === guard.id)?.hp, guard.hp);
  assert.equal(king(cast.units, "red")?.asleep, undefined);
});

test("a hit wakes a sleeper before its slot, even through armour, and its normal action ends resistance", () => {
  const attacker = unit("gold", "automaton", 3, 3);
  const knight = unit("red", "knight", 4, 3);
  knight.asleep = true;
  knight.armour = freshSuit();
  const b = flank(attacker, knight, unit("gold", "fairy", 4, 2, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["hit", "wake", "hit", "sleep"]);
  const wake = n.events[3]!;
  assert.ok(wake.kind === "wake" && wake.cause === "hit");
  assert.doesNotMatch(describe(wake), /missed/);
  const survivor = n.units.find(u => u.id === knight.id)!;
  const [, , fire, electricity] = damage("automaton");
  assert.deepEqual(survivor.hp, afterHits(knight.hp, [0, 0, fire, electricity]));
  assert.equal(survivor.asleep, true);
  assert.equal(survivor.sleepResistant, undefined);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a shoved sleeper wakes at its landing square and keeps resistance until its next ordinary action", () => {
  const b = flank(unit("gold", "fairy", 4, 2), unit("gold", "ogre", 3, 3, 2),
    unit("gold", "fairy", 5, 2, 3));
  const red = king(b.units, "red")!;
  Object.assign(red, { x: 4, y: 3 });
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["sleep", "hit", "wake", "hold"]);
  const wake = n.events[4]!;
  assert.ok(wake.kind === "wake" && wake.cause === "hit");
  assert.equal(square(wake.actor), "F4");
  assert.equal(king(n.units, "red")?.sleepResistant, true);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a King woken by the other King's strike keeps resistance through its forced hold", () => {
  const red = unit("red", "king", 4, 3);
  red.asleep = true;
  const b = position(unit("gold", "king", 3, 3), red, unit("gold", "fairy", 5, 3));
  const n = resolve(b, { gold: red, red });
  assert.deepEqual(n.events.map(e => e.kind), ["hit", "wake", "hold", "hold"]);
  assert.ok(legal(n, "red", { x: 4, y: 2 }));
  const answer = resolve(n, { ...hold(n), red: { x: 4, y: 2 } });
  assert.deepEqual(answer.events.map(e => e.kind), ["move", "hold", "sleep"]);
});

test("Sorcerer bonuses leave a waking Knight alert and Fairies switch targets", () => {
  const knight = unit("gold", "knight", 4, 3);
  knight.asleep = true;
  const mage = unit("gold", "sorcerer", 5, 3, 2);
  const b = flank(knight, mage, unit("red", "fairy", 3, 3), unit("red", "fairy", 4, 4, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["wake", "move", "cast", "hit", "sleep"]);
  assert.equal(n.units.find(u => u.id === knight.id)?.sleepResistant, true);
  assert.equal(n.units.find(u => u.id === mage.id)?.asleep, true);
});

test("a King's strike makes a fresh Fairy flee before she can sing", () => {
  const fairy = unit("red", "fairy", 5, 3);
  const b = position(unit("gold", "king", 4, 3), unit("red", "king", 9, 6), fairy);
  const n = resolve(b, { ...hold(b), gold: fairy });
  assert.deepEqual(n.events.map(e => e.kind), ["hit", "hold", "move", "move"]);
  const fled = n.units.find(u => u.id === fairy.id)!;
  assert.equal(fled.x, fairy.x + 2);
  assert.ok(fled.hp[1] < retreatHP.standard[1]);
});

test("a healthy Fairy pursues the King after the last enemy follower falls", () => {
  const fairy = unit("gold", "fairy", 1, 1);
  const knight = unit("red", "knight", 1, 0);
  knight.hp[0] = damage("king")[0];
  const b = flank(fairy, knight);
  const n = resolve(b, { ...hold(b), gold: knight });
  assert.deepEqual(n.events.map(e => e.kind), ["hit", "hold", "move"]);
  assert.equal(square(n.units.find(u => u.id === fairy.id)!), "C3");
  assert.equal(n.result, undefined);
});

test("a wounded Fairy takes two retreat steps, checking obstacles and the exit on each one", () => {
  for (const side of ["gold", "red"] as const) {
    const x = (distance: number) => side === "gold" ? distance : WIDTH - 1 - distance;
    const fairy = unit(side, "fairy", x(4), 3);
    const b = flank(fairy, unit(other(side), "knight", x(5), 3));
    b.first = side;
    fairy.hp = [...retreatHP.standard];
    assert.equal(rules.fairy(fairy, b).kind, "sleep");
    for (const channel of [0, 1, 2, 3] as const) {
      fairy.hp[channel]--;
      const n = resolve(b, hold(b));
      assert.deepEqual(n.events.slice(2, 4).map(e => e.kind), ["move", "move"]);
      assert.equal(n.units.find(u => u.id === fairy.id)?.x, x(2));
      fairy.hp[channel]++;
    }
    fairy.hp[1] = retreatHP.standard[1] - 1;
    b.pillars = [{ x: x(2), y: 3 }];
    const detour = resolve(b, hold(b)).units.find(u => u.id === fairy.id)!;
    assert.equal(detour.x, x(2));
    assert.equal(Math.abs(detour.y - 3), 1);
    fairy.x = x(1);
    const gone = resolve(b, hold(b));
    assert.deepEqual(gone.events.slice(2, 4).map(e => e.kind), ["move", "withdraw"]);
    assert.equal(gone.reserve[0]?.id, fairy.id);
  }
});

test("two Fairies cost one activation, even when a Sorcerer puts it ahead of the regular slot", () => {
  const guard = unit("red", "guard", 4, 3, 3);
  const b = flank(unit("gold", "fairy", 3, 3), unit("gold", "fairy", 3, 4, 2),
    unit("red", "squire", 5, 4), unit("red", "sorcerer", 4, 2, 2), guard);
  const n = resolve(b, hold(b));
  // The Squire can equip the sleeping Guard. Only the Sorcerer grants an activation.
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "sleep", "equip", "sleep", "cast", "wake", "hit"]);
  assert.deepEqual(actorIds(n).slice(-2), [guard.id, guard.id]);
  assert.equal(n.units.find(u => u.id === guard.id)?.asleep, undefined);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("sleep skips a whole activation, including private state changes, regeneration and follow-ups", () => {
  const guard = unit("gold", "guard", 3, 3);
  const shaman = unit("gold", "shaman", 2, 3, 2);
  const berserker = unit("gold", "berserker", 8, 6, 3);
  guard.roleState = { guardResting: true };
  shaman.hp[0] = 150;
  for (const u of [guard, shaman, berserker]) u.asleep = true;
  const b = flank(guard, shaman, berserker);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "wake", "wake", "wake"]);
  assert.ok(n.units.every(u => !u.asleep));
  assert.deepEqual(n.units.find(u => u.id === guard.id)?.roleState, guard.roleState);
  assert.deepEqual(n.units.find(u => u.id === shaman.id)?.hp, shaman.hp);
  assert.deepEqual(king(n.units, "red")?.hp, king(b.units, "red")?.hp);
  assert.equal(guard.asleep, true);
});

test("sleep follows survivors through a shift and clears on return from reserve", () => {
  const rear = unit("gold", "guard", 0, 3);
  const front = unit("gold", "guard", 4, 3, 2);
  rear.asleep = front.asleep = true;
  const b = flank(rear, front);
  const end = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  const next = nextBattle(end);
  assert.equal(next.units.find(u => u.id === front.id)?.asleep, true);
  assert.equal(next.reserve.find(u => u.id === rear.id)?.asleep, undefined);
  assert.equal(end.reserve.find(u => u.id === rear.id)?.asleep, true);
});

test("a new Catapult needs two crewed activations to load every boulder, including the first", () => {
  const b = flank();
  const engine = buy(b, "gold", "catapult")!;
  assert.ok(place(b, "gold", engine.id, { x: 0, y: 1 }));
  const first = resolve(b, hold(b));
  const second = resolve(first, hold(first));
  const third = resolve(second, hold(second));
  const fourth = resolve(third, { ...hold(third), red: { x: 8, y: 6 } });
  const fifth = resolve(fourth, hold(fourth));
  const sixth = resolve(fifth, hold(fifth));
  const turns = [first, second, third, fourth, fifth, sixth];
  assert.deepEqual(turns.map(t => t.events.at(-1)?.kind),
    ["reload", "reload", "launch", "reload", "reload", "launch"]);
  assert.deepEqual(turns.map(t => t.boulders.length), [0, 0, 1, 0, 0, 1]);
});

test("returning Catapults start unloaded while survivors keep their loading progress", () => {
  const b = flank();
  const rear = buy(b, "gold", "catapult")!;
  const front = buy(b, "gold", "catapult")!;
  assert.ok(place(b, "gold", rear.id, { x: 0, y: 1 }));
  assert.ok(place(b, "gold", front.id, { x: 1, y: 1 }));
  const loading = resolve(b, hold(b));
  const next = nextBattle(resolve(afterProgress(loading), { ...hold(loading), red: "withdraw" }));
  assert.ok(place(next, "gold", king(next.reserve, "gold")!.id, { x: 0, y: 2 }));
  assert.ok(place(next, "gold", rear.id, { x: 0, y: 3 }));
  deployKing(next, "red");
  const first = resolve(next, hold(next));
  const second = resolve(first, hold(first));
  const third = resolve(second, { ...hold(second), red: { x: 8, y: 3 } });
  const shots = (turn: Battle) => turn.events.flatMap(e => e.kind === "launch" ? [e.actor.id] : []);
  assert.deepEqual([shots(first), shots(second), shots(third)], [[], [front.id], [rear.id]]);
});

test("a Catapult can aim between enemies and prefers a direct hit on equal coverage", () => {
  const engine = unit("gold", "catapult", 1, 3);
  engine.roleState = { reload: 0 };
  const b = flank(engine, unit("red", "knight", 5, 2), unit("red", "knight", 7, 4, 2));
  king(b.units, "gold")!.y = 3;
  const shot = rules.catapult(engine, b);
  assert.ok(shot.kind === "launch");
  assert.deepEqual(shot.center, { x: 6, y: 3 });
  b.units.push(unit("red", "knight", 5, 3, 3));
  b.units.find(u => u.slot === 2)!.x = 6;
  const direct = rules.catapult(engine, b);
  assert.ok(direct.kind === "launch");
  assert.deepEqual(direct.center, { x: 5, y: 3 });
});

test("a shot outlives a wrecked Catapult and follows neither king nor launcher", () => {
  const b = position(unit("gold", "king", 3, 3), unit("red", "king", 9, 6), unit("red", "knight", 5, 3));
  const engine = buy(b, "gold", "catapult")!;
  assert.deepEqual(engine.hp, profiles.catapult.hp);
  assert.equal(engine.coin, undefined);
  assert.ok(place(b, "gold", engine.id, { x: 4, y: 3 }));
  engine.roleState = { reload: 0 };
  engine.hp[0] = 1;
  const launched = resolve(b, hold(b));
  assert.deepEqual(launched.events.map(e => e.kind), ["hold", "hold", "launch", "hit"]);
  assert.deepEqual(launched.fallen, []);
  assert.deepEqual(launched.boulders, [{ x: 5, y: 3 }]);
  assert.ok(!launched.units.some(u => u.id === engine.id));
  const landed = resolve(launched, hold(launched));
  assert.deepEqual(landed.events.map(e => e.kind), ["hold", "hold", "impact", "move"]);
  assert.deepEqual(landed.units.find(u => u.role === "knight")!.hp, afterHits(profiles.knight.hp, [0, catapult.direct, 0, 0]));
  assert.deepEqual(landed.boulders, []);
  assert.deepEqual(launched.boulders, [{ x: 5, y: 3 }]);
});

test("overlapping impacts hit both armies, respect armour and remove casualties before their slots", () => {
  const direct = unit("red", "knight", 5, 3);
  const ally = unit("gold", "monk", 4, 2);
  const enemy = unit("red", "guard", 6, 4, 2);
  const outside = unit("gold", "guard", 3, 3, 2);
  direct.hp[1] = catapult.direct;
  direct.coin = true;
  direct.asleep = ally.asleep = enemy.asleep = outside.asleep = true;
  ally.armour = freshSuit();
  const b = flank(direct, ally, enemy, outside);
  b.boulders = [{ x: 5, y: 3 }, { x: 5, y: 3 }];
  const n = resolve(b, hold(b));
  const impacts = n.events.filter(e => e.kind === "impact");
  assert.deepEqual(impacts.map(e => e.hits.map(h => square(h.target))), [["F4","E3","G5"], ["E3","G5"]]);
  assert.ok(!actorIds(n).includes(direct.id));
  assert.deepEqual(n.fallen, [{ x: 5, y: 3, identity: { side: "red", role: "knight" }, coin: true }]);
  // Only the two surviving sleepers in range wake on impact. The Monk
  // steps into reach, so the Guard now lands a blow too.
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["impact", "wake", "wake", "impact", "move", "wake", "hit"]);
  assert.deepEqual(n.events.flatMap(e => e.kind === "wake" && e.cause === "hit" ? [e.actor.id] : []),
    [ally.id, enemy.id]);
  assert.equal(n.units.find(u => u.id === ally.id)!.hp[1],
    ally.hp[1] + ally.armour[1] - 2 * catapult.splash - damage("guard")[1]);
  assert.equal(n.units.find(u => u.id === ally.id)!.armour, undefined);
  assert.equal(n.units.find(u => u.id === enemy.id)!.hp[1], enemy.hp[1] - 2 * catapult.splash);
  assert.deepEqual(n.units.find(u => u.id === outside.id)!.hp, outside.hp);
  assert.deepEqual(n.events.reduce(bouldersAfter, b.boulders), []);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.deepEqual(n.events.reduce(fallenAfter, [] as Cell[]), n.fallen.map(publicCell));
});

test("a fresh unarmoured King survives one direct boulder in retreat range", () => {
  const b = flank();
  b.boulders = [{ x: 0, y: 0 }];
  const n = resolve(b, hold(b));
  assert.equal(n.result, undefined);
  assert.deepEqual(king(n.units, "gold")!.hp, afterHits(profiles.king.hp, [0, catapult.direct, 0, 0]));
  assert.equal(aiOrder(n, "gold"), "withdraw");
});

test("an incoming boulder allows a wounded king to dodge or a Priest to revive it before the result", () => {
  const b = flank();
  b.boulders = [{ x: 0, y: 0 }];
  const royal = king(b.units, "gold")!;
  royal.hp[1] = catapult.direct; // A wounded King can die on impact but survive the splash.
  const dead = resolve(b, hold(b));
  assert.equal(dead.result?.winner, "red");
  assert.deepEqual(dead.events.map(e => e.kind), ["hold", "hold", "impact", "kingFall"]);
  const dodged = resolve(b, { ...hold(b), gold: { x: 1, y: 1 } });
  assert.equal(king(dodged.units, "gold")!.hp[1], royal.hp[1] - catapult.splash);
  const priest = unit("gold", "priest", 1, 0);
  priest.armour = freshSuit();
  b.units.push(priest);
  const saved = resolve(b, hold(b));
  assert.equal(saved.result, undefined);
  assert.equal(king(saved.units, "gold")!.hp[1], revival.revivedHP);
  assert.deepEqual(saved.events.map(e => e.kind), ["hold", "hold", "impact", "kingFall", "revive"]);
});

test("withdrawal shifts a pending shot through deployment and a newly deployed piece can be hit", () => {
  const b = flank();
  b.boulders = [{ x: 1, y: 0 }];
  const end = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(end.boulders, [{ x: 0, y: 0 }]);
  assert.deepEqual(end.events.reduce(bouldersAfter, b.boulders), end.boulders);
  const fresh = nextBattle(end);
  deployKing(fresh, "gold");
  deployKing(fresh, "red");
  const target = buy(fresh, "gold", "archer")!;
  assert.ok(place(fresh, "gold", target.id, fresh.boulders[0]!));
  const n = resolve(fresh, hold(fresh));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "impact", "withdraw"]);
  const archer = n.reserve.find(u => u.id === target.id)!;
  assert.deepEqual(archer.hp, afterHits(target.hp, [0, catapult.direct, 0, 0]));
  assert.equal(n.boulders.length, 0);
});

test("an off-field landing still splashes the edge and consumes the shot", () => {
  const b = flank();
  b.boulders = [{ x: -1, y: 0 }];
  const n = resolve(b, hold(b));
  assert.equal(king(n.units, "gold")!.hp[1], profiles.king.hp[1] - catapult.splash);
  assert.match(describe(n.events[2]!), /beyond the field/);
  assert.deepEqual(n.boulders, []);
});

test("a Catapult needs at least one awake neighbour of an eligible allied race", () => {
  const engine = unit("gold", "catapult", 3, 3);
  engine.roleState = { reload: 0 };
  for (const role of ROLES) {
    const helper = unit("gold", role, 4, 4, 2);
    const b = position(engine, helper, unit("red", "king", 9, 6));
    const eligible = !["wolf", "beast", "fairy", "ghost", "catapult"].includes(role);
    assert.equal(rules.catapult(engine, b).kind, eligible ? "launch" : "skip", role);
    helper.asleep = true;
    assert.equal(rules.catapult(engine, b).kind, "skip", role);
    b.units.push(unit("gold", "squire", 3, 4, 3));
    assert.equal(rules.catapult(engine, b).kind, "launch", role);
  }
});

test("a Fairy pauses reloading only if the crew is still asleep when the Catapult acts", () => {
  for (const wakesFirst of [false, true]) {
    const engine = unit("gold", "catapult", 2, 3, wakesFirst ? 2 : 1);
    engine.roleState = { reload: 2 };
    const knight = unit("gold", "knight", 3, 3, wakesFirst ? 1 : 2);
    const b = flank(engine, knight, unit("red", "fairy", 4, 3));
    b.first = "red";
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.slice(2).map(e => e.kind),
      wakesFirst ? ["sleep", "wake", "reload"] : ["sleep", "wake"]);
    assert.equal(n.units.find(u => u.id === engine.id)!.roleState?.reload, wakesFirst ? 1 : 2);
  }
});

test("neighbouring Catapults and enemies cannot operate an unattended Catapult", () => {
  const b = flank(unit("gold", "catapult", 2, 2), unit("gold", "catapult", 2, 3, 2));
  king(b.units, "red")!.x = 3;
  king(b.units, "red")!.y = 2;
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold"]);
  assert.deepEqual(n.boulders, []);
});

test("a king can crew diagonally, step away during the first load and return to finish cranking", () => {
  const b = flank(unit("gold", "catapult", 2, 2));
  const crew = { x: 1, y: 1 };
  const first = resolve(b, { gold: crew, red: hold(b).red });
  assert.deepEqual(first.events.map(e => e.kind), ["move", "hold", "reload"]);
  const paused = resolve(first, { ...hold(first), gold: { x: 0, y: 0 } });
  assert.deepEqual(paused.events.map(e => e.kind), ["hold", "move"]);
  assert.equal(paused.units.find(u => u.role === "catapult")!.roleState?.reload, 1);
  const resumed = resolve(paused, { ...hold(paused), gold: crew });
  assert.equal(resumed.events.at(-1)?.kind, "reload");
  assert.equal(resolve(resumed, hold(resumed)).events.at(-1)?.kind, "launch");
});

test("a Catapult rechecks its crew after earlier actions and an airborne boulder still lands", () => {
  const engine = unit("gold", "catapult", 2, 3);
  engine.roleState = { reload: 0 };
  const b = flank(engine, unit("gold", "knight", 3, 3, 2));
  const first = resolve(b, hold(b));
  assert.deepEqual(first.events.slice(2).map(e => e.kind), ["launch", "move"]);
  const second = resolve(first, { ...hold(first), red: { x: 8, y: 6 } });
  assert.deepEqual(second.events.slice(2).map(e => e.kind), ["impact", "move"]);
  assert.equal(second.units.find(u => u.role === "catapult")!.roleState?.reload, 2);
});

test("support pieces skip Catapults for the next valid ally, including when choosing whom to follow", () => {
  const engine = unit("gold", "catapult", 3, 2, 2);
  const knight = unit("gold", "knight", 4, 4, 3);
  engine.hp[0]--;
  knight.hp[0]--;
  for (const role of ["healer", "shaman", "sorcerer", "squire"] as const) {
    const actor = unit("gold", role, 3, 3);
    const b = flank(actor, engine, knight);
    const action = rules[role](actor, b);
    assert.ok(action.kind === "cast" || action.kind === "heal" || action.kind === "equip");
    assert.equal(action.target.id, knight.id);
    assert.equal(rules[role](actor, flank(actor, engine)).kind, "move");
  }
  const machine = unit("gold", "automaton", 4, 4, 3);
  const squire = unit("gold", "squire", 3, 3);
  const equip = rules.squire(squire, flank(squire, engine, machine));
  assert.ok(equip.kind === "equip" && equip.target.id === machine.id);
});

test("targeting rules check every form before selecting a patient, sleeper, host, partner or fighter", () => {
  for (const role of ROLES) {
    const ally = unit("gold", role, 4, 3, 2);
    ally.hp[0]--;
    const enemy = unit("red", role, 4, 3);
    const check = (caster: "healer" | "shaman" | "fairy" | "ghost" | "squire" | "witch", ...others: Unit[]) => {
      const actor = unit("gold", caster, 3, 3);
      return rules[caster](actor, position(actor, ...others)).kind;
    };
    for (const healer of ["healer", "shaman"] as const) {
      assert.equal(check(healer, ally) === "heal", ![healer, "ghost", "automaton", "catapult"].includes(role), role);
    }
    assert.equal(check("fairy", enemy) === "sleep",
      !["zombie", "skeleton", "ghost", "fairy", "automaton", "catapult"].includes(role), role);
    assert.equal(check("ghost", enemy) === "possess", !["ghost", "automaton", "catapult"].includes(role), role);
    const eligible = !["king", "ghost", "catapult"].includes(role);
    assert.equal(check("witch", ally, unit("red", "knight", 5, 3)) === "polymorph", eligible, role);
    assert.equal(check("witch", enemy, unit("gold", "knight", 3, 4, 3)) === "polymorph", eligible, role);
    assert.equal(check("squire", ally) === "equip",
      ["king", "knight", "mercenary", "archer", "elf", "samurai", "zombie", "skeleton", "guard", "pikemen",
        "ghoul", "barbarian", "berserker", "amazon", "monk", "automaton", "ogre", "efreet"].includes(role), role);
    if (role === "wolf" || role === "beast") assert.ok(canFight(ally));
  }
});

test("Fairies and Ghosts skip both kinds of machine before selecting targets", () => {
  for (const role of ["automaton", "catapult"] as const) {
    const machine = unit("red", role, 3, 2);
    const knight = unit("red", "knight", 4, 4, 2);
    for (const caster of ["fairy", "ghost"] as const) {
      const actor = unit("gold", caster, 3, 3);
      const action = rules[caster](actor, flank(actor, machine, knight));
      assert.ok(action.kind === "sleep" || action.kind === "possess");
      assert.equal(action.target.id, knight.id);
      assert.equal(rules[caster](actor, position(actor, machine)).kind, caster === "ghost" ? "hold" : "move");
    }
  }
});

test("a Witch can exchange an allied or enemy Automaton with a Knight, skipping Catapults", () => {
  for (const side of ["gold", "red"] as const) {
    const witch = unit("gold", "witch", 3, 3);
    const ally = unit("gold", side === "gold" ? "automaton" : "knight", 4, 3, 2);
    const enemy = unit("red", side === "red" ? "automaton" : "knight", 5, 3, 2);
    const near = unit("gold", "catapult", 3, 4, 3);
    const far = unit("red", "catapult", 4, 4, 3);
    const b = flank(witch, ally, enemy, near, far);
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.slice(2, 5).map(e => e.kind), ["polymorph", "hit", "hit"]);
    for (const [piece, partner] of [[ally, enemy], [enemy, ally]] as const) {
      const changed = n.units.find(u => u.id === piece.id)!;
      assert.equal(changed.role, partner.role);
      // Each participant is now hit by its previous form.
      assert.deepEqual(changed.hp, afterHits(piece.hp, piece.role));
      assert.deepEqual(changed.max, piece.max);
    }
    assert.equal(rules.witch(witch, flank(witch, far, ally)).kind, "hold");
    assert.equal(rules.witch(witch, flank(witch, enemy, near)).kind, "move");
  }
});

test("a fresh Catapult survives a Wizard bolt but one Efreet blast destroys it without a body", () => {
  for (const role of ["wizard", "efreet"] as const) {
    const b = flank(unit("gold", role, 3, 3), unit("red", "catapult", 4, 3));
    const n = resolve(b, hold(b));
    const attack = n.events[2];
    assert.ok(attack?.kind === "lightning" || attack?.kind === "blast");
    assert.equal(attack.hits[0]?.target.role, "catapult");
    const engine = n.units.find(u => u.role === "catapult");
    if (role === "wizard") {
      assert.deepEqual(engine?.hp, afterHits(profiles.catapult.hp, role));
    } else {
      assert.equal(engine, undefined);
      assert.deepEqual(n.fallen, []);
    }
  }
});

test("an Efreet closes to contact and fires through an Automaton without chaining or hitting a third square", () => {
  const efreet = unit("gold", "efreet", 1, 3);
  const first = unit("red", "automaton", 3, 3);
  const second = unit("red", "knight", 4, 3, 2);
  const beyond = unit("red", "guard", 5, 3, 3);
  const beside = unit("red", "guard", 3, 4, 4);
  const b = flank(efreet, first, second, beyond, beside);
  assert.deepEqual(rules.efreet(efreet, b), { kind: "move", to: { x: 2, y: 3 } });
  efreet.x = 2;
  const n = resolve(b, hold(b));
  const blast = n.events[2];
  assert.ok(blast?.kind === "blast");
  assert.deepEqual(blast.hits.map(h => square(h.target)), ["D4", "E4"]);
  assert.deepEqual(blast.end, { x: 4, y: 3 });
  const hp = (u: Unit) => n.units.find(v => v.id === u.id)!.hp;
  assert.deepEqual(hp(first), afterHits(first.hp, "efreet"));
  assert.deepEqual(hp(second), afterHits(second.hp, "efreet"));
  assert.deepEqual(hp(beyond), beyond.hp);
  assert.deepEqual(hp(beside), beside.hp);
});

test("a diagonal blast carries through a dying enemy into an ally and replays both casualties", () => {
  const efreet = unit("gold", "efreet", 4, 3);
  const enemy = unit("red", "knight", 3, 2);
  const ally = unit("gold", "monk", 2, 1, 2);
  enemy.hp[2] = damage("efreet")[2];
  ally.hp[3] = damage("efreet")[3];
  ally.coin = true;
  const b = flank(efreet, enemy, ally);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "blast"]);
  const blast = n.events[2]!;
  assert.match(describe(blast), /D3 \(slain\), ally C2 \(slain\)/);
  assert.deepEqual(n.fallen, [
    { x: 3, y: 2, identity: { side: "red", role: "knight" } },
    { x: 2, y: 1, identity: { side: "gold", role: "monk" }, coin: true },
  ]);
  assert.deepEqual(n.events.reduce(fallenAfter, [] as Cell[]), n.fallen.map(publicCell));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("an Efreet's blast crosses an empty second square and stops at the field edge", () => {
  for (const y of [1, 2]) {
    const b = flank(unit("gold", "efreet", 4, y), unit("red", "knight", 4, y - 1));
    const blast = resolve(b, hold(b)).events[2];
    assert.ok(blast?.kind === "blast");
    assert.equal(blast.hits.length, 1);
    assert.deepEqual(blast.end, { x: 4, y: 0 });
  }
});

test("an Efreet retreats at the usual thresholds even with an enemy in reach", () => {
  const efreet = unit("gold", "efreet", 3, 3);
  const b = flank(efreet, unit("red", "knight", 4, 3));
  for (const i of [0, 1, 2, 3] as const) {
    efreet.hp = [...retreatHP.standard];
    assert.equal(rules.efreet(efreet, b).kind, "blast");
    efreet.hp[i]--;
    assert.deepEqual(rules.efreet(efreet, b), { kind: "move", to: { x: 2, y: 3 } });
  }
  efreet.x = 0;
  assert.equal(rules.efreet(efreet, b).kind, "withdraw");
});

test("friendly fire can lose the war or bring down both kings for a draw", () => {
  for (const both of [false, true]) {
    const gold = unit("gold", "king", 5, 3);
    const red = unit("red", "king", 4, 3);
    gold.hp[2] = damage("efreet")[2];
    if (both) red.hp[3] = damage("efreet")[3];
    const b = position(gold, red, unit("gold", "efreet", 3, 3));
    const n = resolve(b, hold(b));
    assert.deepEqual(n.result, both ? { winner: null, reason: "draw", final: true }
      : { winner: "red", reason: "regicide", final: true });
    assert.deepEqual(n.events.flatMap(e => e.kind === "kingFall" ? [square(e.actor)] : []), n.fallen.map(square));
    assert.deepEqual(n.fallen.map(square), both ? ["E4", "F4"] : ["F4"]);
  }
});

test("a Wizard closes to two squares and a banner in reach can draw the whole spell", () => {
  const wizard = unit("gold", "wizard", 1, 3);
  const knight = unit("red", "knight", 4, 3);
  const flag = unit("red", "flagbearer", 4, 4, 2);
  const b = flank(wizard, knight);
  assert.deepEqual(rules.wizard(wizard, b), { kind: "move", to: { x: 2, y: 3 } });
  wizard.x = 2;
  knight.x = 3;
  b.units.push(flag);
  const distracted = rules.wizard(wizard, b);
  assert.ok(distracted.kind === "lightning");
  assert.deepEqual(distracted.arcs.map(a => a.target.id), [flag.id]);
  flag.x = 5;
  const contact = rules.wizard(wizard, b);
  assert.ok(contact.kind === "lightning" && contact.arcs[0]?.target === knight);
});

test("a nonconductive Archer takes the full bolt without passing it to touching conductors", () => {
  const wizard = unit("gold", "wizard", 1, 3);
  const archer = unit("red", "archer", 3, 3);
  const knight = unit("red", "knight", 3, 2, 2);
  const guard = unit("red", "guard", 4, 4, 3);
  const b = flank(wizard, archer, knight, guard);
  const n = resolve(b, hold(b));
  const bolt = n.events[2];
  assert.ok(bolt?.kind === "lightning");
  assert.deepEqual(bolt.hits.map(h => h.target.id), [archer.id]);
  const hpAfter = (piece: Unit) => n.units.find(u => u.id === piece.id)!.hp;
  assert.deepEqual(hpAfter(archer), afterHits(archer.hp, "wizard"));
  assert.deepEqual(hpAfter(knight), knight.hp);
  assert.deepEqual(hpAfter(guard), guard.hp);
});

test("lightning traces a King's conducting armour before the bolt itself can break it", () => {
  const [cut, blunt, fire, shock] = damage("king");
  const boltDamage = damage("wizard");
  const intactSuit = [cut + boltDamage[0], blunt + boltDamage[1]] as const;
  for (const armour of [intactSuit, [cut, blunt + 1], [cut + 1, blunt]] as const) {
    const target = unit("red", "king", 4, 3);
    target.armour = [...armour];
    const guard = unit("red", "guard", 5, 3);
    const b = position(unit("gold", "king", 3, 3), target, unit("gold", "wizard", 2, 3), guard);
    const n = resolve(b, { ...hold(b), gold: target });
    const bolt = n.events[2];
    assert.ok(bolt?.kind === "lightning");
    const intact = armour[0] > cut && armour[1] > blunt;
    assert.deepEqual(bolt.hits.map(h => h.target.id), intact ? [target.id, guard.id] : [target.id]);
    const hit = king(n.units, "red")!;
    const throughArmour = [0, 0, boltDamage[2], boltDamage[3]] as const;
    assert.deepEqual(hit.hp, afterHits(target.hp, [0, 0, fire, shock], intact ? throughArmour : boltDamage));
    assert.equal(hit.armour, undefined);
  }
});

test("lightning floods a diamond once, crosses a dying ally and continues through an armoured Archer", () => {
  // D4 forks to E3 and E5. Both touch F4, the only link to G4.
  const wizard = unit("gold", "wizard", 1, 3);
  const knight = unit("red", "knight", 3, 3);
  const guard = unit("red", "guard", 4, 2, 2);
  const mercenary = unit("red", "mercenary", 4, 4, 3);
  const ally = unit("gold", "samurai", 5, 3, 2);
  const pikes = unit("red", "pikemen", 6, 3, 4);
  const archer = unit("red", "archer", 7, 3, 5);
  const last = unit("red", "knight", 8, 3, 6);
  knight.hp[3] = ally.hp[3] = damage("wizard")[3];
  guard.armour = freshSuit();
  archer.armour = freshSuit();
  const b = flank(wizard, knight, guard, mercenary, ally, pikes, archer, last);
  const n = resolve(b, hold(b));
  const bolt = n.events[2];
  assert.ok(bolt?.kind === "lightning");
  assert.deepEqual(bolt.hits.map(h => [square(h.from), square(h.target), h.lethal]), [
    ["B4", "D4", true], ["D4", "E3", false], ["D4", "E5", false],
    ["E3", "F4", true], ["F4", "G4", false], ["G4", "H4", false], ["H4", "I4", false],
  ]);
  assert.match(describe(bolt), /ally F4 \(slain\)/);
  const survivor = (piece: Unit) => n.units.find(u => u.id === piece.id)!;
  for (const u of [guard, mercenary, pikes, archer, last]) {
    const [, , fire, shock] = damage("wizard");
    assert.deepEqual(survivor(u).hp, afterHits(u.hp, u.armour ? [0, 0, fire, shock] : "wizard"));
  }
  const [cut, blunt] = damage("wizard");
  for (const u of [guard, archer]) {
    assert.deepEqual(survivor(u).armour, [u.armour![0] - cut, u.armour![1] - blunt]);
  }
  assert.deepEqual(n.fallen.map(square), ["D4", "F4"]);
  assert.ok(!actorIds(n).includes(ally.id) && !actorIds(n).includes(knight.id));
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen.map(publicCell)), n.fallen.map(publicCell));
  assert.deepEqual(n.events.reduce(afterEvent, b.units).map(square), n.units.map(square));
  assert.deepEqual(resolve({ ...b, units: b.units.toReversed() }, hold(b)).events[2], bolt);
});

test("a Sorcerer's bonus bolt shatters a Skeleton and the next cast finds a new target", () => {
  const wizard = unit("gold", "wizard", 2, 3, 2);
  const skeleton = unit("red", "skeleton", 3, 3);
  skeleton.hp[3] = damage("wizard")[3];
  const guard = unit("red", "guard", 4, 3, 2);
  const b = flank(unit("gold", "sorcerer", 1, 3), wizard, skeleton, guard);
  const n = resolve(b, hold(b));
  const bolts = n.events.filter(e => e.kind === "lightning");
  assert.deepEqual(bolts.map(e => e.hits.map(h => h.target.role)), [["skeleton"], ["guard"]]);
  assert.match(describe(bolts[0]!), /shattered/);
  assert.deepEqual(n.fallen, []);
  assert.equal(n.units.find(u => u.id === guard.id)!.hp[3], guard.hp[3] - damage("wizard")[3]);
});

test("a direct lightning strike can end the war without jumping from a king", () => {
  const b = flank(unit("red", "wizard", 2, 0), unit("gold", "guard", 0, 1));
  b.first = "red";
  king(b.units, "gold")!.hp[3] = damage("wizard")[3];
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "lightning", "kingFall", "move"]);
  assert.deepEqual(n.result, { winner: "red", reason: "regicide", final: true });
  assert.deepEqual(n.fallen.map(square), ["A1"]);
  assert.equal(n.units.find(u => u.role === "guard")!.hp[3], profiles.guard.hp[3]);
});

test("one Samurai sweep breaks a fresh suit and only its elemental damage gets through", () => {
  const target = unit("red", "guard", 4, 3);
  target.armour = freshSuit();
  const b = flank(unit("gold", "samurai", 3, 3), target);
  const n = resolve(b, hold(b));
  const struck = n.units.find(u => u.id === target.id)!;
  const [, , fire, shock] = damage("samurai");
  assert.deepEqual(struck.hp, afterHits(target.hp, [0, 0, fire, shock]));
  assert.equal(struck.armour, undefined);
});

test("a samurai sweeps all adjacent enemies in one event, then advances on the cleared square", () => {
  const samurai = unit("gold", "samurai", 3, 3);
  const bone = unit("red", "skeleton", 3, 4, 2);
  const victim = unit("red", "knight", 4, 3);
  const survivor = unit("red", "mercenary", 4, 4, 3);
  const ally = unit("gold", "knight", 2, 3, 2);
  victim.hp[0] = bone.hp[0] = damage("samurai")[0];
  const b = flank(samurai, victim, bone, survivor, ally);
  const n = resolve(b, hold(b));
  const sweep = n.events[2];
  assert.ok(sweep?.kind === "sweep");
  assert.deepEqual(sweep.hits.map(h => [square(h.target), h.lethal]), [["E4",true], ["D5",true], ["E5",false]]);
  assert.equal(square(n.units.find(u => u.id === samurai.id)!), "E4");
  assert.deepEqual(n.fallen.map(publicCell), [{ x: 4, y: 3 }]);
  assert.deepEqual(n.units.find(u => u.id === survivor.id)!.hp, afterHits(survivor.hp, "samurai"));
  assert.deepEqual(n.units.find(u => u.id === ally.id)!.hp, ally.hp);
  assert.deepEqual(n.events.reduce(fallenAfter, b.fallen.map(publicCell)), n.fallen.map(publicCell));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  assert.doesNotMatch(JSON.stringify(n.events), /"(hp|max|slot|damage)":/);
});

test("a Samurai completes its sweep and steps onto the fallen king's square", () => {
  const b = position(unit("gold", "king", 0, 0), unit("gold", "samurai", 3, 3),
    unit("red", "king", 4, 3), unit("red", "elf", 3, 2));
  for (const u of b.units) if (u.side === "red") u.hp[0] = damage("samurai")[0];
  const n = resolve(b, hold(b));
  assert.equal(n.result?.reason, "regicide");
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "sweep", "kingFall", "move"]);
  assert.equal(square(n.units.find(u => u.role === "samurai")!), "E4");
  assert.equal(n.fallen.length, 2);
  assert.equal(n.units.filter(u => u.side === "red").length, 0);
});

test("only the Healer gives a wounded King at diagonal contact priority over a closer patient", () => {
  for (const role of ["healer", "shaman"] as const) {
    const caster = unit("gold", role, 1, 1);
    const guard = unit("gold", "guard", 1, 2, 2);
    const b = flank(caster, guard);
    const crown = king(b.units, "gold")!;
    guard.hp[0]--;
    crown.hp[3]--;
    const action = rules[role](caster, b);
    assert.equal(action.kind, "heal");
    assert.equal(action.target.id, role === "healer" ? crown.id : guard.id);
  }
});

test("a healthy adjacent King or a distant wounded King cannot distract a Healer from a nearby patient", () => {
  const healer = unit("gold", "healer", 1, 1);
  const guard = unit("gold", "guard", 2, 2, 2);
  const b = flank(healer, guard);
  const crown = king(b.units, "gold")!;
  guard.hp[1]--;
  for (const adjacent of [true, false]) {
    crown.y = adjacent ? 1 : 3;
    crown.hp[0] = crown.max[0] - (adjacent ? 0 : 1);
    const action = rules.healer(healer, b);
    assert.equal(action.kind, "heal");
    assert.equal(action.target.id, guard.id);
  }
});

test("a Healer retreats before treating the King only below half of any starting pool, even after fatigue", () => {
  for (const channel of [0, 1, 2, 3] as const) {
    const healer = unit("gold", "healer", 1, 1);
    const b = flank(healer);
    king(b.units, "gold")!.hp[0]--;
    healer.max[channel] -= 4;
    healer.hp[channel] = Math.ceil(profiles.healer.hp[channel] / 2);
    assert.equal(rules.healer(healer, b).kind, "heal");
    healer.hp[channel]--;
    assert.deepEqual(rules.healer(healer, b), { kind: "move", to: { x: 0, y: 1 } });
    healer.x = 0;
    assert.equal(rules.healer(healer, b).kind, "withdraw");
  }
});

test("only healers next to the acting healer on the same side boost a heal, with one fatigue cost", () => {
  const b = flank(unit("gold", "healer", 1, 1), unit("gold", "healer", 2, 2, 2),
    unit("gold", "healer", 5, 5, 3), unit("red", "healer", 2, 1));
  king(b.units, "gold")!.hp = [20, 20, 20, 20];
  const n = resolve(b, hold(b));
  const patient = king(n.units, "gold")!;
  assert.deepEqual(patient.hp, healing.map(hp => 20 + Math.round(hp * (1 + HEALER_BONUS))));
  assert.deepEqual(patient.max, profiles.king.hp.map(hp => hp - 1));
  assert.doesNotMatch(JSON.stringify(n.events), /strength/);
});

test("a sleeping Healer contributes its group bonus only after waking", () => {
  for (const wakesFirst of [false, true]) {
    const helper = unit("gold", "healer", 2, 2, wakesFirst ? 1 : 2);
    helper.asleep = true;
    const b = flank(helper, unit("gold", "healer", 1, 1, wakesFirst ? 2 : 1));
    king(b.units, "gold")!.hp = [20, 20, 20, 20];
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.slice(2).map(e => e.kind), wakesFirst ? ["wake", "heal"] : ["heal", "wake"]);
    const strength = wakesFirst ? 1 + HEALER_BONUS : 1;
    assert.deepEqual(king(n.units, "gold")!.hp, healing.map(hp => 20 + Math.round(hp * strength)));
  }
});

test("a shaman pays for a strong heal, with fatigue but no group multiplier", () => {
  const shaman = unit("gold", "shaman", 1, 0);
  const b = flank(shaman, unit("gold", "shaman", 2, 0, 2));
  king(b.units, "gold")!.hp = [10, 20, 30, 40];
  const n = resolve(b, hold(b));
  const before = king(b.units, "gold")!;
  assert.deepEqual(king(n.units, "gold")!.hp, before.hp.map((hp, i) => hp + healing[i]! * shamanStats.strength));
  assert.deepEqual(king(n.units, "gold")!.max, profiles.king.hp.map(hp => hp - 1));
  assert.deepEqual(n.units.find(u => u.id === shaman.id)!.hp, shaman.hp.map(hp => hp - shamanStats.cost));
  assert.deepEqual(n.units.find(u => u.slot === 2)!.hp, profiles.shaman.hp);
  assert.equal(n.events.filter(e => e.kind === "heal").length, 1);
  assert.deepEqual(shaman.hp, profiles.shaman.hp);
  assert.doesNotMatch(JSON.stringify(n.events), /cost|strength|regenerate|Retreating/);
});

test("a Shaman regenerates before paying only for pools where the patient gains HP", () => {
  const shaman = unit("gold", "shaman", 1, 0);
  shaman.hp[0] -= 3;
  shaman.hp[1] -= 20;
  const b = flank(shaman);
  const patient = king(b.units, "gold")!;
  patient.hp[0] -= 2;
  patient.hp[2] -= 1; // Fatigue alone closes this wound.
  patient.hp[3] -= 5;

  const n = resolve(b, hold(b));
  const healed = king(n.units, "gold")!;
  assert.deepEqual(healed.hp, healed.max);
  assert.deepEqual(healed.max, patient.max.map((hp, i) => i === 1 ? hp : hp - 1));
  const caster = n.units.find(u => u.id === shaman.id)!;
  assert.deepEqual(caster.hp, [
    shaman.max[0] - 1 - shamanStats.cost,
    shaman.hp[1] + shamanStats.regenerate,
    shaman.hp[2],
    shaman.hp[3] - shamanStats.cost,
  ]);
});

test("a shaman regenerates during retreat and resumes work only after a substantial recovery", () => {
  const shaman = unit("gold", "shaman", 4, 2);
  shaman.hp[2] = shamanStats.retreatBelow - 1;
  const b = flank(shaman);
  const n = resolve(b, hold(b));
  const fleeing = n.units.find(u => u.id === shaman.id)!;
  assert.equal(square(fleeing), "D3");
  assert.deepEqual(fleeing.hp, shaman.hp.map((hp, i) => i === 2 ? hp + shamanStats.regenerate : hp));
  assert.deepEqual(fleeing.max, shaman.max.map((hp, i) => i === 2 ? hp - 1 : hp));
  const patient = unit("gold", "knight", 4, 2, 2);
  patient.hp[0] = 70;
  n.units.push(patient);
  fleeing.hp[2] = shamanStats.resumeAt - 1;
  assert.equal(rules.shaman(fleeing, n).kind, "move");
  fleeing.hp[2] = shamanStats.resumeAt;
  const recovered = rules.shaman(fleeing, n);
  assert.equal(recovered.kind, "heal");
  assert.equal(recovered.nextState?.shamanRetreating, false);
  fleeing.x = 0;
  fleeing.hp[0] = 1;
  assert.equal(resolve(n, hold(n)).reserve[0]!.id, shaman.id);
});

test("two Squires prompt two strikes from the same Knight without stacking armour or spending its turn", () => {
  const knight = unit("gold", "knight", 3, 3, 3);
  const enemy = unit("red", "king", 4, 3);
  const b = position(unit("gold", "king", 0, 0), enemy, knight,
    unit("gold", "squire", 2, 2), unit("gold", "squire", 2, 4, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["equip", "hit", "equip", "hit", "hit"]);
  assert.deepEqual(n.events.flatMap(e => e.kind === "hit" ? [e.actor.id] : []), [knight.id, knight.id, knight.id]);
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(enemy.hp, "knight", "knight", "knight"));
  assert.deepEqual(n.units.find(u => u.id === knight.id)!.armour, freshSuit());
});

test("a Squire can arm a King that held and prompt a royal strike", () => {
  const royal = unit("gold", "king", 3, 3);
  const b = position(royal, unit("red", "king", 4, 3), unit("gold", "squire", 2, 3));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "equip", "hit"]);
  assert.deepEqual(king(n.units, "gold")!.armour, freshSuit());
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(profiles.king.hp, "king"));
});

test("a Squire's warning after an Efreet moves also burns the ally behind the enemy", () => {
  const efreet = unit("gold", "efreet", 2, 3);
  const enemy = unit("red", "king", 4, 3);
  const behind = unit("gold", "catapult", 5, 3, 3);
  const b = position(unit("gold", "king", 0, 0), enemy, efreet, unit("gold", "squire", 2, 2, 2), behind);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["move", "equip", "blast"]);
  const blast = n.events[4];
  assert.ok(blast?.kind === "blast" && blast.actor.id === efreet.id);
  assert.deepEqual(blast.hits.map(h => h.target.id), [enemy.id, behind.id]);
  assert.deepEqual(blast.end, publicCell(behind));
  assert.deepEqual(king(n.units, "red")!.hp, afterHits(enemy.hp, "efreet"));
  assert.ok(!n.units.some(u => u.id === behind.id));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a Squire-prompted blast and the Efreet's own blast both reach the second enemy", () => {
  const efreet = unit("gold", "efreet", 3, 3, 2);
  const victim = unit("red", "knight", 4, 3);
  const behind = unit("red", "monk", 5, 3, 2);
  const b = flank(unit("gold", "squire", 2, 3), efreet, victim, behind);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2, 6).map(e => e.kind), ["equip", "blast", "hit", "blast"]);
  assert.deepEqual(n.units.find(u => u.id === victim.id)!.hp, afterHits(victim.hp, "efreet", "efreet"));
  assert.deepEqual(n.units.find(u => u.id === behind.id)!.hp, afterHits(behind.hp, "efreet", "efreet"));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a Squire prompts one Samurai cut and only the Samurai's own activation sweeps", () => {
  const samurai = unit("gold", "samurai", 3, 3, 2);
  const first = unit("red", "guard", 4, 3);
  const second = unit("red", "guard", 3, 4, 2);
  const b = flank(unit("gold", "squire", 2, 3), samurai, first, second);
  const n = resolve(b, hold(b));
  const actions = n.events.filter(e => "actor" in e && e.actor.id === samurai.id);
  assert.deepEqual(actions.map(e => e.kind), ["hit", "sweep", "move"]);
  assert.deepEqual(n.units.find(u => u.id === first.id)!.hp, afterHits(first.hp, "samurai", "samurai"));
  assert.deepEqual(n.units.find(u => u.id === second.id)!.hp, afterHits(second.hp, "samurai"));
});

test("a squire grants a single contact strike without spending the guard's normal activation", () => {
  const guard = unit("gold", "guard", 3, 3, 2);
  guard.roleState = { guardResting: true };
  const b = flank(unit("gold", "squire", 2, 3), guard, unit("red", "knight", 4, 3));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "equip", "hit", "hit", "hit"]);
  assert.deepEqual(actorIds(n).slice(2), ["gold1", "gold2", "red1", "gold2"]);
  assert.deepEqual(n.units.find(u => u.role === "knight")!.hp, afterHits(profiles.knight.hp, "guard", "guard"));
  const protectedGuard = n.units.find(u => u.id === guard.id)!;
  const [cut, , fire, shock] = damage("knight");
  const throughSuit = [cut - SQUIRE_ARMOUR, 0, fire, shock] as const;
  assert.deepEqual(protectedGuard.hp, afterHits(guard.hp, throughSuit));
  assert.equal(protectedGuard.armour, undefined);
  assert.doesNotMatch(JSON.stringify(n.events), /armour|guardResting/);
  const again = resolve({ ...n, first: "gold" }, hold(n));
  // The Squire replaces the broken suit before the next strike.
  assert.deepEqual(again.units.find(u => u.id === guard.id)!.hp, afterHits(protectedGuard.hp, throughSuit));
  assert.equal(again.units.find(u => u.id === guard.id)!.armour, undefined);
  assert.equal(guard.armour, undefined);
});

test("Squires follow eligible fighters, respect contact range and skip Wizards and Sorcerers", () => {
  const squire = unit("gold", "squire", 1, 1);
  const b = position(squire, unit("gold", "sorcerer", 1, 2, 2), unit("gold", "wizard", 2, 2, 4));
  const home = rules.squire(squire, b);
  assert.ok(home.kind === "move" && home.to.x === 0);
  const pikes = unit("gold", "pikemen", 4, 1, 3);
  b.units.push(pikes, unit("red", "guard", 6, 1));
  assert.deepEqual(rules.squire(squire, b), { kind: "move", to: { x: 2, y: 1 } });
  squire.x = 3;
  const equip = rules.squire(squire, b);
  assert.ok(equip.kind === "equip" && !equip.strike);
  pikes.armour = [1, 1];
  assert.equal(rules.squire(squire, b).kind, "hold");
  restore(pikes);
  assert.equal(pikes.armour, undefined);
});

test("a Squire's strike can convert a victim or fell a king before the fighter's normal action", () => {
  const victim = unit("red", "knight", 4, 3);
  victim.hp[0] = damage("zombie")[0];
  const b = flank(unit("gold", "squire", 2, 3), unit("gold", "zombie", 3, 3, 2), victim);
  const n = resolve(b, hold(b));
  assert.equal(n.events[3]!.kind, "convert");
  assert.ok(!actorIds(n).includes(victim.id));
  assert.deepEqual(n.fallen, []);
  b.units.splice(b.units.indexOf(victim), 1);
  const k = king(b.units, "red")!;
  k.x = 4;
  k.y = 3;
  k.hp[0] = damage("zombie")[0];
  const end = resolve(b, hold(b));
  assert.deepEqual(end.events.map(e => e.kind), ["hold", "hold", "equip", "hit", "kingFall", "hold"]);
  assert.deepEqual(end.result, { winner: "gold", reason: "regicide", final: true });
});

test("a banner draws shots and pursuit within three squares without overriding a king or a ready melee hit", () => {
  const archer = unit("gold", "archer", 3, 3);
  const flag = unit("red", "flagbearer", 6, 3, 2);
  const nearer = unit("red", "guard", 3, 5);
  const b = flank(archer, nearer, flag);
  const shot = rules.archer(archer, b);
  assert.ok(shot.kind === "hit" && shot.target.id === flag.id);
  const knight = unit("gold", "knight", 3, 3);
  assert.deepEqual(rules.knight(knight, b), { kind: "move", to: { x: 4, y: 3 } });
  flag.x = 7;
  const normal = rules.archer(archer, b);
  assert.ok(normal.kind === "hit" && normal.target.id === nearer.id);
  flag.x = 5;
  nearer.y = 4;
  const hit = rules.knight(knight, b);
  assert.ok(hit.kind === "hit" && hit.target.id === nearer.id);
  const pike = rules.pikemen(unit("gold", "pikemen", 3, 3), b);
  assert.ok(pike.kind === "hit" && pike.target.id === flag.id);
  b.units.splice(b.units.indexOf(archer), 1);
  const k = king(b.units, "gold")!;
  k.x = k.y = 3;
  flag.x = 4;
  const order = resolve(b, { gold: nearer, red: king(b.units, "red")! }).events[0]!;
  assert.ok(order.kind === "hit" && order.target.id === nearer.id);
});

test("an Automaton pursues the closest enemy and can still strike a nearby Flagbearer", () => {
  const machine = unit("gold", "automaton", 3, 3);
  const guard = unit("red", "guard", 3, 5);
  const flag = unit("red", "flagbearer", 6, 3, 2);
  const b = flank(machine, guard, flag);
  const step = rules.automaton(machine, b);
  assert.ok(step.kind === "move");
  assert.deepEqual(step.to, { x: 3, y: 4 });
  flag.x = 4;
  const strike = rules.automaton(machine, b);
  assert.ok(strike.kind === "hit" && strike.target.id === flag.id);
});

test("an Automaton ignores an adjacent banner on both a Squire's warning and its own strike", () => {
  const machine = unit("gold", "automaton", 3, 3, 2);
  const guard = unit("red", "guard", 4, 3);
  const flag = unit("red", "flagbearer", 4, 4, 2);
  const b = flank(unit("gold", "squire", 2, 3), machine, guard, flag);
  const n = resolve(b, hold(b));
  const targets = n.events.flatMap(e => e.kind === "hit" && e.actor.id === machine.id ? [e.target.id] : []);
  assert.deepEqual(targets, [guard.id, guard.id]);
});

test("a sleeping Flagbearer remains a normal target and draws attacks again immediately on waking", () => {
  const archer = unit("gold", "archer", 3, 3);
  const flag = unit("red", "flagbearer", 6, 3);
  flag.asleep = true;
  const nearer = unit("red", "guard", 3, 5, 2);
  const b = flank(archer, flag, nearer);
  for (const first of ["gold", "red"] as const) {
    const n = resolve({ ...b, first }, hold(b));
    const shot = n.events.find(e => e.kind === "hit" && e.actor.id === archer.id);
    assert.ok(shot?.kind === "hit");
    assert.equal(shot.target.id, first === "gold" ? nearer.id : flag.id);
  }
  nearer.y = 6;
  flag.x = 5;
  const shot = rules.archer(archer, b);
  assert.ok(shot.kind === "hit" && shot.target.id === flag.id);
});

test("a flagbearer advances, holds at contact and retreats as soon as wounded", () => {
  const flag = unit("red", "flagbearer", 7, 3);
  const b = flank(unit("gold", "archer", 4, 3), flag);
  assert.deepEqual(rules.flagbearer(flag, b), { kind: "move", to: { x: 6, y: 3 } });
  const hit = resolve(b, hold(b));
  assert.equal(square(hit.units.find(u => u.id === flag.id)!), "I4");
  flag.x = 5;
  assert.equal(rules.flagbearer(flag, b).kind, "hold");
  flag.hp[3]--;
  assert.deepEqual(rules.flagbearer(flag, b), { kind: "move", to: { x: 6, y: 3 } });
  flag.x = 9;
  assert.equal(resolve(b, hold(b)).reserve[0]!.id, flag.id);
});

test("a Ghost moving into a pillar stays vulnerable until its next activation beside the host", () => {
  const ghost = unit("gold", "ghost", 7, 4);
  const b = flank(ghost, unit("red", "knight", 9, 5));
  const pillar = { x: 8, y: 5 };
  b.pillars = [pillar];
  const entered = resolve(b, hold(b));
  assert.equal(square(entered.units[2]!), square(pillar));
  assert.deepEqual(entered.events.map(e => e.kind), ["hold", "hold", "move", "hit"]);
  assert.equal(entered.units[2]!.hp[0], ghost.hp[0] - damage("knight")[0]);
  const attack = resolve(entered, hold(entered));
  assert.deepEqual(attack.events.map(e => e.kind), ["hold", "hold", "hit", "possess", "hit", "eject"]);
  assert.equal(attack.units.find(u => u.id === ghost.id)!.hp[0], ghost.hp[0] - 2 * damage("knight")[0]);
  assert.deepEqual(attack.pillars, [pillar]);
  // A second Ghost cannot drift through the first one.
  const follower = unit("gold", "ghost", 7, 4, 2);
  const step = rules.ghost(follower, { ...entered, units: [...entered.units, follower] });
  assert.ok(step.kind === "move");
  assert.notDeepEqual(step.to, pillar);
});

test("a Ghost borrows a King's royal strike after its orders, then returns control immediately", () => {
  const gold = unit("gold", "king", 3, 3);
  const ghost = unit("red", "ghost", 4, 3);
  const ally = unit("gold", "guard", 3, 4);
  const b = position(gold, unit("red", "king", 9, 4), ghost, ally);
  b.first = "red";
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(0, 5).map(e => e.kind), ["hold", "hold", "possess", "hit", "eject"]);
  const strike = n.events[3];
  assert.ok(strike?.kind === "hit" && strike.actor.possessed && strike.actor.side === "red");
  assert.equal(strike.target.id, ally.id);
  assert.deepEqual(n.units.find(u => u.id === ally.id)!.hp, afterHits(profiles.guard.hp, "king"));
  assert.equal(king(n.units, "gold")!.id, gold.id);
  assert.ok(legal(n, "gold", gold));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a sleeping King skips its own order but can still be possessed later that turn", () => {
  const b = flank(unit("gold", "ghost", 8, 6), unit("red", "guard", 9, 5));
  const red = king(b.units, "red")!;
  red.asleep = true;
  assert.deepEqual(aiOrder(b, "red"), publicCell(red));
  assert.ok(!legal(b, "red", "withdraw"));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(1, 5).map(e => e.kind), ["wake", "possess", "hit", "eject"]);
  assert.equal(king(n.units, "red")!.sleepResistant, true);
  assert.ok(legal(n, "red", red));
});

test("a wounded King can be driven onto the enemy edge and captured by a second possession", () => {
  for (const side of ["red", "gold"] as const) {
    const captor = other(side);
    const rear = captor === "gold" ? 0 : 9;
    const b = flank(unit(captor, "ghost", rear, 2));
    const k = king(b.units, side)!;
    Object.assign(k, { x: captor === "gold" ? 1 : 8, y: 3 });
    k.hp[1] = retreatHP.standard[1] - 1;
    b.front = captor === "gold" ? -COAST : COAST;
    const edge = resolve(b, hold(b));
    assert.equal(edge.result, undefined);
    assert.equal(king(edge.units, side)!.x, rear);
    assert.equal(king(edge.units, side)!.side, side);
    const n = resolve(edge, hold(edge));
    assert.deepEqual(n.result, { winner: captor, reason: "capture", final: true });
    const end = n.events.at(-1)!;
    assert.ok(end.kind === "capture");
    assert.match(describe(end), /captured/);
    assert.equal(n.front, b.front);
    assert.equal(n.fallen.length + n.reserve.length, 0);
    assert.deepEqual(n.events.reduce(afterEvent, edge.units.map(visible)), n.units.map(visible));
  }
});

test("when both Ghosts threaten capture the first one ends the war immediately", () => {
  for (const first of ["gold", "red"] as const) {
    const b = flank(unit("gold", "ghost", 1, 6), unit("red", "ghost", 8, 0));
    b.first = first;
    for (const k of b.units.filter(u => u.role === "king")) {
      k.x = k.side === "red" ? 0 : 9;
      k.hp[0] = retreatHP.standard[0] - 1;
    }
    const n = resolve(b, hold(b));
    assert.deepEqual(n.result, { winner: first, reason: "capture", final: true });
    assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "possess", "capture"]);
  }
});

test("royal withdrawal prevents a pending capture and ends only the battle", () => {
  const b = flank(unit("gold", "ghost", 1, 6));
  const red = king(b.units, "red")!;
  red.x = 0;
  red.hp[0] = retreatHP.standard[0] - 1;
  const n = resolve(afterProgress(b), { ...hold(b), gold: "withdraw" });
  assert.deepEqual(n.result, { winner: "red", reason: "withdrawal", final: false });
  assert.equal(n.events[0]?.kind, "withdraw");
  assert.ok(!n.events.some(e => e.kind === "possess"));
});

test("a possessed King can be slain by its army and revived for its original owner", () => {
  const k = unit("gold", "king", 3, 3);
  k.side = "red";
  k.coin = true;
  k.asleep = true;
  k.hp[0] = damage("knight")[0];
  k.possession = { ghost: unit("red", "ghost", 3, 4) };
  const b = position(k, unit("red", "king", 9, 3), unit("gold", "knight", 4, 3));
  b.coins = { gold: 0, red: 1 };
  const dead = resolve(b, hold(b));
  assert.deepEqual(dead.result, { winner: "red", reason: "regicide", final: true });
  assert.match(describe(dead.events.at(-1)!), /Gold king fell/);
  assert.deepEqual(dead.fallen[0]?.identity, { role: "king", side: "gold" });
  assert.equal(dead.fallen[0]?.coin, undefined);
  b.coins = { gold: 1, red: 0 };
  b.units.push(unit("gold", "priest", 3, 2, 2));
  const n = resolve(b, hold(b));
  assert.equal(n.result, undefined);
  const revived = king(n.units, "gold")!;
  assert.equal(revived.side, "gold");
  assert.equal(revived.source, "revived");
  assert.equal(revived.coin, true);
  assert.ok(!revived.possession && !n.units.some(u => u.role === "ghost"));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a wounded Ghost waits without a host and hunts through stone when one appears", () => {
  const ghost = unit("gold", "ghost", 0, 3);
  const b = position(ghost, unit("red", "ghost", 3, 3));
  ghost.hp = [1, 1, 1, 1];
  b.pillars = [{ x: 1, y: 3 }];
  assert.deepEqual(rules.ghost(ghost, b), { kind: "hold" });
  b.units.push(unit("red", "skeleton", 2, 3, 2));
  assert.deepEqual(rules.ghost(ghost, b), { kind: "move", to: { x: 1, y: 3 } });
});

test("a Mercenary gets one attack for each side in either initiative order", () => {
  for (const first of ["gold", "red"] as const) {
    const ghost = unit("gold", "ghost", 7, 5);
    const host = unit("red", "mercenary", 8, 5);
    const b = flank(ghost, host);
    b.first = first;
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.slice(2).map(e => e.kind), first === "gold"
      ? ["possess", "hit", "eject", "hit"] : ["hit", "possess", "hit", "eject"]);
    assert.equal(king(n.units, "red")!.hp[0], profiles.king.hp[0] - damage("mercenary")[0]);
    assert.equal(n.units.find(u => u.id === ghost.id)!.hp[0], ghost.hp[0] - damage("mercenary")[0]);
    assert.equal(n.units.find(u => u.id === host.id)!.side, "red");
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
    assert.deepEqual(resolve(b, hold(b)), n);
  }
});

test("a Sorcerer can give a Ghost a second possession of the same fighter in one turn", () => {
  for (const mageFirst of [true, false]) {
    const ghost = unit("gold", "ghost", 7, 5, mageFirst ? 2 : 1);
    const mage = unit("gold", "sorcerer", 7, 4, mageFirst ? 1 : 2);
    const host = unit("red", "mercenary", 8, 5);
    const b = flank(mage, ghost, host);
    const n = resolve(b, hold(b));
    const attack = ["possess", "hit", "eject"];
    assert.deepEqual(n.events.slice(2).map(e => e.kind), mageFirst
      ? ["cast", ...attack, "hit", ...attack] : [...attack, "hit", "cast", ...attack]);
    const cast = n.events.find(e => e.kind === "cast");
    assert.ok(cast?.kind === "cast" && cast.target.id === ghost.id);
    assert.equal(king(n.units, "red")!.hp[0], profiles.king.hp[0] - 2 * damage("mercenary")[0]);
    assert.equal(n.units.find(u => u.id === ghost.id)!.hp[0], ghost.hp[0] - damage("mercenary")[0]);
    assert.ok(!n.units.some(u => u.possession));
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
  }
});

test("a possessed Sorcerer can accelerate a second Ghost without looping back to its possessor", () => {
  const b = flank(unit("gold", "ghost", 3, 3), unit("gold", "ghost", 5, 3, 2),
    unit("red", "sorcerer", 4, 3), unit("red", "knight", 6, 3, 2));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2, 8).map(e => e.kind), ["possess", "cast", "possess", "move", "eject", "eject"]);
  assert.ok(!n.units.some(u => u.possession));
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a sleeping host spends the borrowed action waking, then acts normally", () => {
  const ghost = unit("gold", "ghost", 7, 5);
  const host = unit("red", "wolf", 8, 5);
  host.asleep = true;
  const b = flank(ghost, host);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["possess", "wake", "eject", "hit"]);
  assert.equal(king(n.units, "red")!.hp[0], profiles.king.hp[0]);
  assert.equal(n.units.find(u => u.id === ghost.id)!.hp[0], ghost.hp[0] - damage("wolf")[0]);
  assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));
});

test("a possessed Healer heals the Ghost's ally, then tends its own side", () => {
  const ghost = unit("gold", "ghost", 2, 3);
  const host = unit("red", "healer", 3, 3);
  const gold = unit("gold", "king", 3, 2);
  const red = unit("red", "king", 4, 3);
  gold.hp[0] = red.hp[0] = 50;
  const b = position(gold, red, ghost, host);
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["possess", "heal", "eject", "heal"]);
  assert.deepEqual(n.events.flatMap(e => e.kind === "heal" ? [e.target.side] : []), ["gold", "red"]);
});

test("a possessed Wolf finishes both steps before the Ghost emerges beside its new square", () => {
  const host = unit("red", "wolf", 1, 1);
  const b = flank(host, unit("gold", "ghost", 0, 1));
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["possess", "move", "move", "eject", "hit"]);
  assert.equal(square(n.units[2]!), "D4");
  assert.equal(square(n.units[3]!), "D3");
});

test("ejection searches beyond blocked neighbours and falls back to reserve on a full board", () => {
  const host = unit("red", "flagbearer", 4, 3);
  const b = flank(host, unit("gold", "ghost", 3, 3));
  b.pillars.push({ x: 3, y: 3 }); // The Ghost entered through stone.
  const free = { x: 4, y: 1 };
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 10; x++) {
      if (![...b.units, free].some(u => u.x === x && u.y === y)) b.pillars.push({ x, y });
    }
  }
  const n = resolve(b, hold(b));
  assert.equal(square(n.units.at(-1)!), "E2");
  b.pillars.push(free);
  const full = resolve(b, hold(b));
  assert.equal(full.reserve[0]?.role, "ghost");
  assert.equal(full.inactiveTurns, 1);
  assert.ok(!legal(full, "gold", "withdraw"));
  assert.equal(full.units[2]?.side, "red");
  assert.deepEqual(full.events.reduce(afterEvent, b.units.map(visible)), full.units.map(visible));
});

test("survivors keep their order ahead of all reserves, even when earlier slots return", () => {
  for (const side of ["gold", "red"] as const) {
    const b = opening();
    const first = buy(b, side, "healer")!;
    const second = buy(b, side, "guard")!;
    const third = buy(b, side, "monk")!;
    const x = side === "gold" ? 0 : WIDTH - 1;
    assert.ok(place(b, side, third.id, { x, y: 0 }));
    assert.ok(place(b, side, second.id, { x, y: 1 }));
    b.result = { winner: side, reason: "withdrawal", final: false };
    const next = nextBattle(b);
    const recruit = buy(next, side, "squire")!;
    assert.ok(place(next, side, recruit.id, { x, y: 2 }));
    assert.ok(place(next, side, first.id, { x, y: 3 }));
    assert.ok(!place(next, side, first.id, { x, y: 1 }));
    assert.ok(!place(next, side, third.id, { x, y: 4 }));
    const k = king(next.reserve, side)!;
    assert.ok(place(next, side, k.id, { x, y: 4 }));
    assert.deepEqual(initiative(next).map(u => u.id), [k.id, third.id, second.id, recruit.id, first.id]);
  }
});

test("a Ghost cannot steal a follower through its own shoreline", () => {
  const host = unit("red", "mercenary", 0, 3);
  host.hp[0] = retreatHP.standard[0] - 1;
  const b = flank(unit("gold", "ghost", 0, 2), host);
  b.front = -COAST;
  b.first = "gold";
  const n = resolve(b, hold(b));
  assert.deepEqual(n.events.slice(2).map(e => e.kind), ["possess", "move", "eject", "move"]);
  assert.deepEqual(n.events.flatMap(e => e.kind === "move" ? [e.to] : []), [{ x: 0, y: 2 }, { x: 1, y: 2 }]);
  assert.equal(n.units.find(u => u.id === host.id)?.side, "red");
  assert.equal(n.reserve.length, 0);
});

test("a retreating host joins the Ghost's reserve permanently with a new initiative slot", () => {
  for (const side of ["gold", "red"] as const) {
    const edge = side === "gold" ? 0 : WIDTH - 1;
    const host = unit(other(side), "mercenary", edge, 1);
    const ghost = unit(side, "ghost", edge, 2);
    const ally = unit(side, "healer", edge, 3, 2);
    host.hp[0] = 20;
    ghost.hp[0]--;
    const b = flank(host, ally, ghost);
    b.first = side;
    const n = resolve(b, hold(b));
    assert.deepEqual(n.events.flatMap(e => e.kind === "withdraw" ? [e.actor.id] : []), [host.id]);
    assert.ok(!n.events.some(e => e.kind === "eject"));
    assert.deepEqual(n.reserve.map(u => [u.id, u.side, u.slot, u.hp[0]]),
      [[ghost.id, side, 1, ghost.hp[0]], [host.id, side, 3, 20]]);
    assert.ok(n.reserve.every(u => !u.possession));
    assert.deepEqual(n.coins, b.coins);
    assert.deepEqual(n.events.reduce(afterEvent, b.units.map(visible)), n.units.map(visible));

    const end = resolve(afterProgress(n), { ...hold(n), [other(side)]: "withdraw" });
    const next = nextBattle(end);
    assert.ok(!place(next, other(side), host.id, { x: WIDTH - 1 - edge, y: 1 }));
    assert.ok(place(next, side, host.id, { x: edge, y: 1 }));
    assert.ok(place(next, side, ghost.id, { x: edge, y: 2 }));
    const recruits = initiative(next).filter(u => u.id === host.id || u.id === ghost.id);
    assert.deepEqual(recruits.map(u => [u.id, u.side, u.hp[0]]),
      [[host.id, side, profiles.mercenary.hp[0]], [ghost.id, side, profiles.ghost.hp[0]]]);
  }
});

test("a king's withdrawal releases living hosts before moving the front", () => {
  const host = unit("gold", "mercenary", 0, 1);
  host.possession = { ghost: unit("gold", "ghost", 1, 1, 2) };
  host.hp[0] = 20;
  const b = flank(host);
  const end = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(end.events.map(e => e.kind), ["hold", "eject", "withdraw", "shift"]);
  assert.deepEqual(end.events.reduce(afterEvent, b.units.map(visible)), end.units.map(visible));
  assert.ok(!nextBattle(end).units.some(u => u.possession));
});

test("a king can strike a Ghost in a pillar but cannot step into the stone after it dies", () => {
  const pillar = { x: 1, y: 1 };
  const ghost = unit("red", "ghost", 1, 1);
  const b = flank(ghost);
  ghost.hp[0] = damage("king")[0];
  b.pillars = [pillar];
  assert.equal(deploymentSpace(b, "gold"), 33);
  assert.ok(legal(b, "gold", pillar));
  assert.deepEqual(aiOrder(b, "gold"), pillar);
  const n = resolve(b, { ...hold(b), gold: pillar });
  assert.deepEqual(n.pillars, [pillar]);
  assert.deepEqual(n.fallen, []);
  assert.equal(deploymentSpace(n, "gold"), 33);
  assert.ok(!legal(n, "gold", pillar));
});

test("neutral pillars stop deployment and steps, stay out of initiative and leave shots clear", () => {
  const b = opening();
  const pillar = b.pillars[0]!;
  assert.equal(buy(b, "gold", "pillar"), undefined);
  assert.ok(!place(b, "gold", king(b.reserve, "gold")!.id, pillar));
  const field = position(unit("gold", "king", 1, 4), unit("red", "king", 4, 5),
    unit("gold", "elf", 1, 5));
  field.pillars = [pillar];
  assert.ok(!legal(field, "gold", pillar));
  assert.throws(() => resolve(field, { ...hold(field), gold: pillar }));
  const n = resolve(field, hold(field));
  assert.deepEqual(n.events.map(e => e.kind), ["hold", "hold", "hit"]);
  assert.equal(king(n.units, "red")!.hp[0], profiles.king.hp[0] - damage("elf")[0]);
  field.units[2]!.role = "knight";
  assert.equal(square(resolve(field, hold(field)).units[2]!), "C7");
});

test("pillars scroll off the field and return without becoming bodies or reserves", () => {
  const b = flank();
  b.pillars = [{ x: 0, y: 3 }];
  const shifted = resolve(afterProgress(b), { ...hold(b), red: "withdraw" });
  assert.deepEqual(shifted.pillars, [{ x: -1, y: 3 }]);
  assert.deepEqual(shifted.events.reduce(pillarsAfter, b.pillars), shifted.pillars);
  const next = nextBattle(shifted);
  deployKing(next, "gold");
  deployKing(next, "red");
  const back = resolve(afterProgress(next), { ...hold(next), gold: "withdraw" });
  assert.deepEqual(back.pillars, b.pillars);
  assert.deepEqual(back.fallen, []);
  const again = nextBattle(back);
  deployKing(again, "gold");
  assert.equal(square(king(again.units, "gold")!), "A3");
});

test("Red redeploys reserves with no money and cannot replace losses for free", () => {
  const b = formation();
  assert.equal(b.coins.red, b.settings.startingCoins.red - 1);
  const saved = b.units.find(u => u.side === "red" && u.role === "knight")!;
  b.units = b.units.filter(u => u !== saved);
  b.reserve.push(saved);
  b.coins.red = 0;
  deployAI(b, "red", () => 0);
  assert.ok(b.units.includes(saved));
  assert.equal(b.coins.red, 0);
  b.units = b.units.filter(u => u !== saved);
  deployAI(b, "red", () => 0);
  assert.ok(!b.units.some(u => u.side === "red" && u.role === "knight"));
});
