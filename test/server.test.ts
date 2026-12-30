import { test } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../server/http.js";
import { withOpening } from "../server/openings.js";
import { Practice } from "../server/practice.js";
import { smart } from "../server/smart.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { king, legal, square } from "../shared/board.js";
import { buy, opening, place } from "../shared/game.js";
import type { View } from "../shared/protocol.js";
import { afterHits, recruitDraw } from "./fixtures.js";
import { dropAt, kingOrder, placementAt, ReserveSelection } from "../client/commands.js";
import { afterEvent } from "../client/playback.js";
import { profiles, SQUIRE_ARMOUR } from "../shared/stats.js";

const untimedSettings = { ...DEFAULT_SETTINGS, orderSeconds: 0 };
const DEPLOY_MS = DEFAULT_SETTINGS.deploySeconds * 1000;
const WINDOW_MS = 5000;
const COAST = DEFAULT_SETTINGS.coast;
const budget = DEFAULT_SETTINGS.startingCoins;

// Select an exact opening purchase count for scripted Red formations.
const spendDraw = (count: number) => (count - 0.5) / budget.red;

// Scripted turns use explicit confirmation and no clock.
function untimedPractice(debug = false, random = Math.random) {
  return new Practice(debug, 0, random, untimedSettings);
}

function act(g: Practice, input: object, now = 0) {
  const { version } = g.view("", now);
  assert.equal(g.apply({ version, ...input }, now), 200);
  return g.view("", now);
}

function placeKing(g: Practice, x = 1, y = 3) {
  const id = king(g.view("", 0).battle.reserve, "gold")!.id;
  return act(g, { type: "place", id, to: { x, y } });
}

// Against the scripted Knight on F1, a Knight on E1 opens withdrawal
// without moving either follower before the first front shift.
function placeKnight(g: Practice) {
  const knight = act(g, { type: "buy", role: "knight" }).battle.reserve.at(-1)!;
  act(g, { type: "place", id: knight.id, to: { x: 4, y: 0 } });
  return knight.id;
}

const holdAtHome = { type: "order", confirm: true, order: { x: 0, y: 3 } };

test("Red has a private purse, reserve and placement sequence against Gold", () => {
  const settings = { ...untimedSettings, startingCoins: { gold: 9, red: 2 } };
  const game = new Practice(true, 0, () => 0, settings, "hard", "red");
  const other = new Practice(true, 0, () => 0.99, settings, "hard", "red");
  const start = game.view("", 0);
  assert.deepEqual(start, other.view("", 0));
  assert.equal(start.playerSide, "red");
  assert.deepEqual(start.battle.coins, { red: 2 });
  assert.deepEqual(start.battle.units, []);
  assert.deepEqual(start.battle.reserve.map(u => u.side), ["red"]);
  const selection = new ReserveSelection();
  const { battle, playerSide, version } = act(game, { type: "buy", role: "wolf" });
  assert.deepEqual(battle.coins, { red: 1 });
  selection.update(battle.reserve, start.battle.reserve, playerSide);
  assert.equal(selection.id, battle.reserve[2]!.id);
  const left = { x: 4, y: 3 }, front = { x: 5, y: 3 }, rear = { x: 9, y: 3 };
  assert.equal(placementAt(battle, left, selection.id, playerSide), undefined);
  assert.equal(game.apply({ type: "place", version, id: selection.id, to: left }, 0), 400);
  const first = act(game, placementAt(battle, front, selection.id, playerSide)!).battle;
  selection.update(first.reserve, battle.reserve, playerSide);
  assert.equal(selection.id, battle.reserve[1]!.id);
  const second = act(game, placementAt(first, rear, selection.id, playerSide)!).battle;
  const wolf = second.units.find(u => u.activation === 1)!;
  assert.equal(dropAt(second, wolf, left, playerSide), undefined);
  const swapped = act(game, dropAt(second, wolf, rear, playerSide)!).battle;
  assert.deepEqual(swapped.units.map(u => [square(u), u.activation]), [["J4", 1], ["F4", 2]]);
  const revealed = act(game, { type: "deploy" }).battle;
  assert.equal(revealed.first, "gold");
  assert.ok(king(revealed.units, "gold"));
  assert.ok(king(revealed.units, "red"));
  assert.ok(revealed.units.every(u => u.activation === undefined));
  assert.notDeepEqual(revealed.units.filter(u => u.side === "gold"),
    act(other, { type: "deploy" }).battle.units.filter(u => u.side === "gold"));
});

test("Red can withdraw, receive its levy and surrender at the right coast", () => {
  const game = new Practice(false, 0, () => 0, { ...untimedSettings, coast: 1 }, "hard", "red");
  const knight = act(game, { type: "buy", role: "knight" }).battle.reserve.at(-1)!;
  act(game, { type: "place", id: knight.id, to: { x: 5, y: 3 } });
  const start = act(game, { type: "deploy" }).battle;
  assert.equal(square(king(start.units, "red")!), "J4");
  assert.equal(legal(start, "red", "withdraw"), false);
  act(game, { type: "order", confirm: true, order: { x: 9, y: 3 } });
  const withdraw = { type: "order", order: "withdraw", confirm: true };
  const result = act(game, withdraw).battle;
  assert.equal(result.result?.winner, "gold");
  assert.equal(result.front, 1);
  const next = act(game, { type: "next" }).battle;
  assert.equal(next.mobilization.red.columns, 2);
  assert.equal(next.coins.red, budget.red - 1 + next.mobilization.red.levy);
  assert.ok(next.units.every(u => u.side === "red" || u.source === "survivor"));
  assert.ok(next.reserve.every(u => u.side === "red"));
  act(game, { type: "deploy" });
  assert.deepEqual(act(game, withdraw).battle.result, { winner: "gold", reason: "sea", final: true });
  const replay = game.replay!;
  assert.equal(replay.players.gold.difficulty, "hard");
  assert.deepEqual(replay.players.red, { name: "Player" });
  assert.deepEqual(replay.turns.map(t => [t.start.round, t.start.turn]), [[1, 1], [1, 2], [2, 1]]);
  assert.deepEqual(replay.turns[0]!.start.units, start.units);
  assert.deepEqual(replay.turns[1]!.withdrawal?.board.units, result.units);
  assert.deepEqual(replay.turns[1]!.withdrawal?.result, result.result);
  assert.equal(replay.end.result.reason, "sea");
  assert.deepEqual(JSON.parse(JSON.stringify(replay)), replay);
});

test("Red gets the command window after a forced turn, then can queue, time out and rewind", () => {
  const game = new Practice(false, 0, () => 0, DEFAULT_SETTINGS, {
    name: "Fairy",
    deploy(b, side) {
      assert.equal(side, "gold");
      const fairy = buy(b, side, "fairy")!;
      assert.ok(place(b, side, fairy.id, { x: 4, y: 3 }));
    },
    order(b, side) {
      assert.equal(side, "gold");
      return king(b.units, side)!;
    },
  }, "red");
  const id = game.view("", 0).battle.reserve[0]!.id;
  act(game, { type: "place", id, to: { x: 5, y: 3 } });
  assert.equal(game.view("", DEPLOY_MS).remaining, WINDOW_MS);
  const time = DEPLOY_MS + WINDOW_MS;
  const asleep = game.view("", time);
  assert.equal(king(asleep.battle.units, "red")!.asleep, true);
  assert.equal(asleep.awaitingPlayback, false);
  assert.equal(asleep.remaining, null);
  assert.equal(act(game, { type: "advance" }, time).awaitingPlayback, true);
  assert.equal(act(game, { type: "ready" }, time).remaining, WINDOW_MS);
  act(game, { type: "order", order: { x: 6, y: 3 } }, time);
  const moved = game.view("", time + WINDOW_MS);
  assert.equal(square(king(moved.battle.units, "red")!), "G4");
  const rewound = act(game, { type: "rewind" }, time + WINDOW_MS);
  assert.equal(rewound.playerSide, "red");
  assert.equal(square(king(rewound.battle.units, "red")!), "F4");
});

test("Hard draws a private opening and keeps the Smart King and reinforcements across battles", () => {
  const hard = new Practice(false, 0, () => 0, untimedSettings, "hard");
  const other = new Practice(false, 0, () => 0.99, untimedSettings, "hard");
  assert.deepEqual(hard.view("", 0), other.view("", 0));
  const reference = new Practice(false, 0, () => 0, untimedSettings, withOpening(smart, "wall"));
  function play(g: Practice) {
    const knight = act(g, { type: "buy", role: "knight" }).battle.reserve.at(-1)!;
    act(g, { type: "place", id: knight.id, to: { x: 4, y: 3 } });
    const start = act(g, { type: "deploy" }).battle;
    const first = act(g, holdAtHome).battle;
    act(g, { type: "order", order: "withdraw", confirm: true });
    act(g, { type: "next" });
    const second = act(g, { type: "deploy" }).battle;
    return { start, first, second };
  }
  const actual = play(hard);
  assert.equal(actual.second.round, 2);
  assert.equal(hard.view("", 0).difficulty, "hard");
  assert.deepEqual(actual, play(reference));
  const army = (v: View["battle"]) => v.units.filter(u => u.side === "red");
  assert.notDeepEqual(army(actual.start), army(act(other, { type: "deploy" }).battle));
});

test("different enemy purchases and placements give identical private views until battle starts", () => {
  for (const debug of [false, true]) {
    const small = new Practice(debug, 0, () => 0);
    const large = new Practice(debug, 0, () => 0.99);
    const initial = small.view("", 0);
    assert.deepEqual(initial, large.view("", 0));
    assert.deepEqual(initial.battle.units, []);
    assert.deepEqual(initial.battle.coins, { gold: budget.gold });
    assert.deepEqual(initial.battle.reserve.map(u => u.side), ["gold"]);
    assert.equal(initial.battle.pillars.length, 2);
    const buy = { type: "buy", role: "wolf" };
    assert.deepEqual(act(small, buy), act(large, buy));
    assert.deepEqual(placeKing(small), placeKing(large));
    assert.deepEqual(small.view("", DEPLOY_MS - 1), large.view("", DEPLOY_MS - 1));
    const manual = act(small, { type: "deploy" }).battle;
    const expired = large.view("", DEPLOY_MS).battle;
    assert.equal(manual.coins.red, budget.red - 1);
    assert.equal(expired.coins.red, 0);
    assert.equal(manual.units.filter(u => u.side === "red").length, 2);
    assert.equal(expired.units.filter(u => u.side === "red").length, budget.red + 1);
    for (const battle of [manual, expired]) {
      const red = king(battle.units, "red")!;
      assert.equal(square(red), "J4");
      assert.equal(!!red.debug, debug);
    }
  }
});

test("placement sets the queue, dragging preserves it and redeploying appends to it", () => {
  const g = untimedPractice(false, () => 0);
  const monk = act(g, { type: "buy", role: "monk" }).battle.reserve.at(-1)!;
  const [first, second] = act(g, { type: "buy", role: "wolf" }).battle.reserve.slice(-2);
  function ranks(v: View) {
    assert.ok(v.battle.reserve.every(u => !("activation" in u)));
    return v.battle.units.filter(u => u.activation).sort((a, b) => a.activation! - b.activation!)
      .map(u => [u.id, u.activation]);
  }
  const place = (id: string, y: number | null) =>
    ranks(act(g, { type: "place", id, to: y === null ? null : { x: 3, y } }));
  assert.deepEqual(place(second!.id, 1), [[second!.id, 1]]);
  assert.deepEqual(place(monk.id, 0), [[second!.id, 1], [monk.id, 2]]);
  const all = [[second!.id, 1], [monk.id, 2], [first!.id, 3]];
  assert.deepEqual(place(first!.id, 2), all);
  assert.deepEqual(ranks(placeKing(g)), all);
  assert.deepEqual(place(monk.id, 3), all); // Move onto an empty square.
  assert.deepEqual(place(monk.id, 1), all); // Swap with the first actor.
  assert.deepEqual(place(monk.id, null), [[second!.id, 1], [first!.id, 2]]);
  assert.deepEqual(place(monk.id, 0), [[second!.id, 1], [first!.id, 2], [monk.id, 3]]);
  const extra = act(g, { type: "buy", role: "archer" }).battle.reserve.at(-1)!;
  assert.deepEqual(place(extra.id, 4), [[second!.id, 1], [first!.id, 2], [monk.id, 3], [extra.id, 4]]);
  const battle = act(g, { type: "deploy" }).battle;
  assert.ok(battle.units.every(u => !("activation" in u)));
  const turn = act(g, { type: "order", order: { x: 1, y: 3 }, confirm: true }).battle;
  const actors = turn.events.flatMap(e => "actor" in e && e.actor.side === "gold" ? [e.actor.id] : []);
  assert.deepEqual([...new Set(actors)], [king(battle.units, "gold")!.id, second!.id, first!.id, monk.id, extra.id]);
});

test("the next deployment shows fixed enemies but hides returning pieces and reinforcements", () => {
  const g = untimedPractice(true, () => 0);
  placeKnight(g);
  const first = act(g, { type: "deploy" });
  const red = king(first.battle.units, "red")!;
  act(g, holdAtHome);
  const end = act(g, { type: "order", confirm: true, order: "withdraw" });
  assert.ok(end.battle.reserve.some(u => u.id === red.id));
  const next = act(g, { type: "next" });
  assert.deepEqual(next.battle.units.map(u => [square(u), u.side, u.source]),
    [["G1", "red", "survivor"], ["F1", "gold", "survivor"]]);
  assert.deepEqual(next.battle.units.map(u => u.activation), [undefined, 1]);
  assert.deepEqual(next.battle.events, []);
  assert.deepEqual(next.battle.coins, { gold: budget.gold });
  assert.ok(next.battle.reserve.every(u => u.side === "gold"));
  assert.ok(!JSON.stringify(next).includes(red.id));
  const start = act(g, { type: "deploy" });
  assert.equal(king(start.battle.units, "red")!.id, red.id);
  assert.equal(start.battle.units.filter(u => u.side === "red").length, 3);
  assert.equal(start.battle.coins.red, budget.red - 2);
});

test("the shop spends a single war budget, allows an all-Healer army and never sells kings", () => {
  const g = new Practice();
  const initial = g.view("", 0);
  assert.equal(initial.battle.coins.gold, budget.gold);
  assert.equal(initial.battle.units.filter(u => u.side === "gold").length, 0);
  assert.deepEqual(initial.battle.reserve.map(u => u.role), ["king"]);
  for (const role of ["king", "skeleton", "berserker", "pillar", "unknown", "toString", null, 0]) {
    assert.equal(g.apply({ type: "buy", role, version: 0 }, 0), 400);
  }
  for (let i = 0; i < budget.gold; i++) {
    const v = act(g, { type: "buy", role: "healer" });
    assert.equal(v.battle.coins.gold, budget.gold - 1 - i);
    assert.equal(g.apply({ type: "buy", role: "healer", version: v.version - 1 }, 0), 409);
    act(g, { type: "place", id: v.battle.reserve.at(-1)!.id, to: { x: i % 5, y: Math.floor(i / 5) } });
  }
  assert.equal(g.apply({ type: "buy", role: "archer", version: g.view("", 0).version }, 0), 400);
  const v = act(g, { type: "deploy" });
  assert.equal(v.battle.units.filter(u => u.side === "gold" && u.role === "healer").length, budget.gold);
  assert.equal(v.battle.coins.gold, 0);
  assert.equal(square(king(v.battle.units, "gold")!), "A4");
  assert.equal(g.apply({ type: "buy", role: "knight", version: v.version }, 0), 400);
});

test("a purchased Ghost drifts into a pillar, replays and rewinds without moving the stone", () => {
  const g = untimedPractice(false, () => 0); // Red Knight on F1.
  const bought = act(g, { type: "buy", role: "ghost" }).battle;
  const ghost = bought.reserve.at(-1)!;
  assert.equal(bought.coins.gold, budget.gold - 1);
  const pillar = bought.pillars[0]!;
  assert.equal(g.apply({ type: "place", version: g.view("", 0).version, id: ghost.id, to: pillar }, 0), 400);
  act(g, { type: "place", id: ghost.id, to: { x: 1, y: 6 } });
  const before = act(g, { type: "deploy" }).battle;
  const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  const haunted = act(g, order).battle;
  assert.equal(square(haunted.units.find(u => u.id === ghost.id)!), square(pillar));
  assert.deepEqual(haunted.pillars, before.pillars);
  assert.deepEqual(haunted.events.reduce(afterEvent, before.units), haunted.units);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, order).battle, haunted);
});

test("possession, ejection and rewind preserve both pieces without publishing the hidden Ghost", () => {
  for (const debug of [false, true]) {
    const draws = [0, recruitDraw("zombie")];
    const g = untimedPractice(debug, () => draws.shift() ?? 0);
    const ghost = act(g, { type: "buy", role: "ghost" }).battle.reserve.at(-1)!;
    act(g, { type: "place", id: ghost.id, to: { x: 3, y: 0 } });
    act(g, { type: "deploy" });
    const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
    const first = act(g, order).battle;
    const second = act(g, order).battle;
    const third = act(g, order).battle;
    assert.deepEqual(first.events.map(e => e.kind), ["hold", "hold", "move", "hit"]);
    assert.deepEqual(second.events.map(e => e.kind), ["hold", "hold", "hit", "possess", "move", "eject"]);
    assert.equal(square(second.units.find(u => u.id === ghost.id)!), "G1");
    assert.ok(!second.units.some(u => u.possessed));
    assert.doesNotMatch(JSON.stringify(second), /"(possession|roleState|slot)":/);
    // Gold leads again. The Zombie gets its ordinary attack after ejection.
    assert.deepEqual(third.events.map(e => e.kind), ["hold", "hold", "possess", "move", "eject", "hit"]);
    const free = third.units.find(u => u.id === ghost.id)!;
    assert.equal(square(free), "G3");
    assert.deepEqual(free.debug?.hp, debug ? afterHits(profiles.ghost.hp, "zombie", "zombie", "zombie") : undefined);
    assert.equal(third.units.find(u => u.role === "zombie")!.side, "red");
    if (!debug) {
      assert.deepEqual(second.events.reduce(afterEvent, first.units), second.units);
      assert.deepEqual(third.events.reduce(afterEvent, second.units), third.units);
    }
    assert.deepEqual(act(g, { type: "rewind" }).battle, second);
    assert.deepEqual(act(g, order).battle, third);
    assert.equal(act(g, order).battle.events.at(-1)?.kind, "eject");
  }
});

test("a recruited Leprechaun can steal the last coin and rewind the transfer", () => {
  const draws = [0, recruitDraw("healer")];
  const g = new Practice(false, 0, () => draws.shift() ?? 0, {
    ...untimedSettings, obstacles: 0, startingCoins: { gold: 1, red: 2 },
  });
  const recruit = act(g, { type: "buy", role: "leprechaun" }).battle.reserve.at(-1)!;
  act(g, { type: "place", id: recruit.id, to: { x: 4, y: 3 } });
  act(g, { type: "deploy" });
  const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  for (let i = 0; i < 3; i++) act(g, order);
  const before = act(g, order).battle;
  const stolen = act(g, order).battle;
  assert.deepEqual(before.coins, { gold: 0, red: 1 });
  assert.deepEqual(stolen.coins, { gold: 1, red: 0 });
  assert.ok(stolen.events.some(e => e.kind === "steal" && e.actor.id === recruit.id));
  assert.doesNotMatch(JSON.stringify(stolen), /"coin":/);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, order).battle, stolen);
});

test("a purchased Amazon uses its starting health and throws a replayable two-square javelin", () => {
  const g = untimedPractice(true, () => 0); // Red Knight on F1.
  const bought = act(g, { type: "buy", role: "amazon" }).battle;
  const amazon = bought.reserve.at(-1)!;
  assert.deepEqual(amazon.debug?.hp, profiles.amazon.hp);
  assert.equal(bought.coins.gold, budget.gold - 1);
  act(g, { type: "place", id: amazon.id, to: { x: 3, y: 0 } });
  const opened = act(g, { type: "deploy" }).battle;
  const after = act(g, { type: "order", confirm: true, order: { x: 0, y: 3 } }).battle;
  const throwEvent = after.events[2]!;
  assert.ok(throwEvent.kind === "hit");
  assert.equal(throwEvent.actor.id, amazon.id);
  assert.equal(square(throwEvent.target), "F1");
  assert.deepEqual(after.units.find(u => u.id === throwEvent.target.id)?.debug?.hp, afterHits(profiles.knight.hp, "amazon"));
  assert.deepEqual(after.events.reduce(afterEvent, opened.units).map(square), after.units.map(square));
  assert.doesNotMatch(JSON.stringify(after.events), /"(hp|max|debug|armour)":/);
});

test("a Witch can cast on the first turn and rewind restores both original forms without exposing stats", () => {
  for (const debug of [false, true]) {
    const g = untimedPractice(debug, () => 0); // Red Knight on F1.
    for (const [role, x] of [["witch", 3], ["healer", 4]] as const) {
      const { id } = act(g, { type: "buy", role }).battle.reserve.at(-1)!;
      act(g, { type: "place", id, to: { x, y: 0 } });
    }
    const before = act(g, { type: "deploy" }).battle;
    const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
    const after = act(g, order).battle;
    // The former Healer keeps its contusion HP, low enough for a lone Knight to flee.
    assert.deepEqual(after.events.slice(2).map(e => e.kind), ["polymorph", "move", "move"]);
    const knight = after.units.find(u => u.role === "knight")!;
    assert.equal(knight.side, "gold");
    assert.equal(square(knight), "D2");
    assert.deepEqual(knight.debug?.max, debug ? profiles.healer.hp : undefined);
    if (!debug) assert.deepEqual(after.events.reduce(afterEvent, before.units), after.units);
    assert.doesNotMatch(JSON.stringify(after.events), /"(hp|max|debug|roleState|slot)":/);
    assert.deepEqual(act(g, { type: "rewind" }).battle, before);
    assert.deepEqual(act(g, order).battle, after);
  }
});

test("a Knight turned into a Fairy wakes and casts in its original slot, including after rewind", () => {
  // Red Witch at G1, Knight at F1, Gold Fairy at E1.
  const draws = [spendDraw(2), recruitDraw("witch"), recruitDraw("knight"), .04, 0];
  const g = untimedPractice(false, () => draws.shift() ?? 0);
  const { id } = act(g, { type: "buy", role: "fairy" }).battle.reserve.at(-1)!;
  act(g, { type: "place", id, to: { x: 4, y: 0 } });
  const before = act(g, { type: "deploy" }).battle;
  const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  const after = act(g, order).battle;
  assert.deepEqual(after.events.slice(2).map(e => e.kind), ["sleep", "polymorph", "wake", "sleep"]);
  assert.ok(after.units.some(u => u.id === id && u.role === "knight" && u.asleep));
  assert.deepEqual(after.events.reduce(afterEvent, before.units), after.units);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, order).battle, after);
});

test("a Fairy can put a Knight to sleep after it acts and rewind the visible effect", () => {
  for (const debug of [false, true]) {
    const g = untimedPractice(debug, () => 0); // Red Knight on F1.
    const bought = act(g, { type: "buy", role: "fairy" }).battle;
    const fairy = bought.reserve.at(-1)!;
    assert.equal(bought.coins.gold, budget.gold - 1);
    assert.deepEqual(fairy.debug?.hp, debug ? profiles.fairy.hp : undefined);
    act(g, { type: "place", id: fairy.id, to: { x: 4, y: 0 } });
    act(g, { type: "deploy" });
    const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
    const first = act(g, order).battle;
    assert.deepEqual(first.events.map(e => e.kind), ["hold", "hold", "sleep", "wake"]);
    const second = act(g, order).battle;
    assert.deepEqual(second.events.map(e => e.kind), ["hold", "hold", "hit", "sleep"]);
    assert.equal(second.units.find(u => u.role === "knight")?.asleep, true);
    const third = act(g, order).battle;
    assert.deepEqual(third.events.map(e => e.kind), ["hold", "hold", "sleep", "wake"]);
    assert.ok(third.units.every(u => !u.asleep));
    if (!debug) {
      assert.deepEqual(second.events.reduce(afterEvent, first.units), second.units);
      assert.deepEqual(third.events.reduce(afterEvent, second.units), third.units);
      assert.doesNotMatch(JSON.stringify(second), /"(hp|max|debug|roleState|slot)":/);
    }
    assert.deepEqual(act(g, { type: "rewind" }).battle, second);
    assert.deepEqual(act(g, order).battle, third);
  }
});

test("Catapult warnings survive private deployment and replay and disappear on rewind to before launch", () => {
  const g = untimedPractice(false, () => 0);
  const bought = act(g, { type: "buy", role: "catapult" }).battle;
  assert.equal(bought.coins.gold, budget.gold - 1);
  act(g, { type: "place", id: bought.reserve.at(-1)!.id, to: { x: 1, y: 3 } });
  placeKnight(g);
  act(g, { type: "deploy" });
  const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  const loading = act(g, order).battle;
  const before = act(g, order).battle;
  for (const turn of [loading, before]) {
    assert.ok(turn.events.some(e => e.kind === "reload"));
    assert.deepEqual(turn.boulders, []);
  }
  const fired = act(g, order).battle;
  assert.deepEqual(fired.boulders, [{ x: 5, y: 0 }]);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, order).battle, fired);
  const end = act(g, { type: "order", confirm: true, order: "withdraw" }).battle;
  assert.deepEqual(end.boulders, [{ x: 6, y: 0 }]);
  const placement = act(g, { type: "next" }).battle;
  assert.deepEqual(placement.boulders, end.boulders);
  assert.deepEqual(placement.events, []);
  const next = act(g, { type: "deploy" }).battle;
  const landed = act(g, order).battle;
  assert.equal(landed.events[2]!.kind, "impact");
  assert.deepEqual(landed.boulders, []);
  assert.doesNotMatch(JSON.stringify(landed), /"(hp|max|armour|roleState|debug)":/);
  assert.deepEqual(act(g, { type: "rewind" }).battle, next);
  assert.deepEqual(act(g, order).battle, landed);
});

test("a purchased Efreet fires from E1 through the Knight on F1 and rewinds cleanly", () => {
  const g = untimedPractice(true, () => 0);
  const bought = act(g, { type: "buy", role: "efreet" }).battle;
  const efreet = bought.reserve.at(-1)!;
  assert.equal(bought.coins.gold, budget.gold - 1);
  assert.deepEqual(efreet.debug?.hp, profiles.efreet.hp);
  act(g, { type: "place", id: efreet.id, to: { x: 4, y: 0 } });
  const before = act(g, { type: "deploy" }).battle;
  const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  const after = act(g, order).battle;
  const blast = after.events[2];
  assert.ok(blast?.kind === "blast");
  assert.equal(square(blast.end), "G1");
  assert.deepEqual(blast.hits.map(h => square(h.target)), ["F1"]);
  assert.doesNotMatch(JSON.stringify(blast), /"(hp|max|slot|armour|coin|debug|roleState)":/);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, order).battle, after);
});

test("a purchased Wizard can hit both armies in one replayable cast without revealing health", () => {
  for (const debug of [false, true]) {
    const g = untimedPractice(debug, () => 0); // Red Knight on F1.
    const bought = act(g, { type: "buy", role: "wizard" }).battle;
    const wizard = bought.reserve.at(-1)!;
    assert.equal(bought.coins.gold, budget.gold - 1);
    assert.deepEqual(wizard.debug?.hp, debug ? profiles.wizard.hp : undefined);
    act(g, { type: "place", id: wizard.id, to: { x: 3, y: 0 } });
    const guard = act(g, { type: "buy", role: "guard" }).battle.reserve.at(-1)!;
    act(g, { type: "place", id: guard.id, to: { x: 4, y: 1 } });
    const before = act(g, { type: "deploy" }).battle;
    const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
    const after = act(g, order).battle;
    const bolt = after.events[2];
    assert.ok(bolt?.kind === "lightning");
    assert.deepEqual(bolt.hits.map(h => square(h.target)), ["F1", "E2"]);
    assert.doesNotMatch(JSON.stringify(bolt), /"(hp|max|slot|armour|debug|roleState)":/);
    if (debug) {
      // The allied Guard takes the chained bolt and the Knight’s contact strike.
      assert.deepEqual(after.units.find(u => u.id === guard.id)!.debug!.hp,
        afterHits(profiles.guard.hp, "wizard", "knight"));
    } else {
      assert.deepEqual(after.events.reduce(afterEvent, before.units), after.units);
    }
    assert.deepEqual(act(g, { type: "rewind" }).battle, before);
    assert.deepEqual(act(g, order).battle, after);
  }
});

test("a purchased Barbarian changes icon on arrival, rewinds and replays without revealing health", () => {
  const g = new Practice(false, 0, () => 0, {
    ...untimedSettings, width: 6, height: 5, obstacles: 0, startingCoins: { gold: 1, red: 0 },
  });
  const bought = act(g, { type: "buy", role: "barbarian" }).battle;
  assert.equal(bought.coins.gold, 0);
  const id = bought.reserve.at(-1)!.id;
  act(g, { type: "place", id, to: { x: 2, y: 1 } });
  act(g, { type: "deploy" });
  const hold = { type: "order", confirm: true, order: { x: 0, y: 2 } };
  act(g, hold);
  const before = act(g, hold).battle;
  const after = act(g, hold).battle;
  assert.equal(before.units.find(u => u.id === id)?.role, "barbarian");
  assert.equal(after.units.find(u => u.id === id)?.role, "berserker");
  assert.deepEqual(after.events.map(e => e.kind), ["hold", "hit", "move", "transform"]);
  assert.deepEqual(after.events.reduce(afterEvent, before.units), after.units);
  assert.doesNotMatch(JSON.stringify(after), /"(hp|max|debug|damage|armour|roleState)":/);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, hold).battle, after);
  const blows = act(g, hold).battle;
  assert.deepEqual(blows.events.map(e => e.kind), ["hit", "hold", "hit", "hit", "move"]);
  assert.deepEqual(blows.events.reduce(afterEvent, after.units), blows.units);
});

test("both armies can buy and privately place guards, pikemen and ghouls at one coin each", () => {
  const roles = ["guard", "pikemen", "ghoul"] as const;
  const draws = [spendDraw(roles.length), ...roles.map(recruitDraw)];
  const g = untimedPractice(true, () => draws.shift() ?? 0);
  for (const [y, role] of roles.entries()) {
    const purchase = act(g, { type: "buy", role });
    const id = purchase.battle.reserve.at(-1)!.id;
    const setup = act(g, { type: "place", id, to: { x: 4, y } });
    assert.equal(setup.battle.coins.gold, budget.gold - 1 - y);
    assert.ok(setup.battle.units.every(u => u.side === "gold"));
  }
  const start = act(g, { type: "deploy" });
  for (const side of ["red", "gold"] as const) {
    const army = start.battle.units.filter(u => u.side === side && u.role !== "king");
    assert.deepEqual(army.map(u => u.role), roles);
    assert.deepEqual(army.map(u => u.debug!.hp), roles.map(role => profiles[role].hp));
    assert.equal(start.battle.coins[side], budget[side] - roles.length);
  }
  const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  const first = act(g, order);
  assert.deepEqual(act(g, { type: "rewind" }).battle, start.battle);
  assert.deepEqual(act(g, order).battle, first.battle);
});

test("both armies can privately deploy the support trio and rewind armour without leaking stats", () => {
  const roles = ["shaman", "squire", "flagbearer", "guard"] as const;
  for (const debug of [false, true]) {
    const draws = [spendDraw(roles.length), ...roles.map(recruitDraw)];
    const g = untimedPractice(debug, () => draws.shift() ?? .99);
    for (const [i, role] of roles.entries()) {
      const id = act(g, { type: "buy", role }).battle.reserve.at(-1)!.id;
      const setup = act(g, { type: "place", id, to: { x: 3 + i % 2, y: 2 + Math.floor(i / 2) } });
      assert.ok(setup.battle.units.every(u => u.side === "gold"));
    }
    const start = act(g, { type: "deploy" });
    for (const side of ["red", "gold"] as const) {
      const army = start.battle.units.filter(u => u.side === side && u.role !== "king");
      assert.deepEqual(army.map(u => u.role), roles);
      assert.equal(start.battle.coins[side], budget[side] - roles.length);
      if (debug) assert.deepEqual(army.map(u => u.debug!.hp), roles.map(role => profiles[role].hp));
    }
    const order = { type: "order", confirm: true, order: { x: 0, y: 3 } };
    const first = act(g, order).battle;
    assert.ok(first.events.some(e => e.kind === "equip" && e.actor.side === "gold"));
    const guard = first.units.find(u => u.role === "guard" && u.side === "gold")!;
    assert.deepEqual(guard.debug?.armour, debug ? [SQUIRE_ARMOUR, SQUIRE_ARMOUR] : undefined);
    if (!debug) assert.doesNotMatch(JSON.stringify(first), /"armour"|"hp"|"roleState"/);
    assert.deepEqual(act(g, { type: "rewind" }).battle, start.battle);
    assert.deepEqual(act(g, order).battle, first);
  }
});

test("each wolf purchase adds two independent reserves for one coin, even on the last coin", () => {
  const g = new Practice(true);
  for (let i = 0; i < budget.gold; i++) act(g, { type: "buy", role: "wolf" });
  const v = g.view("", 0);
  const wolves = v.battle.reserve.filter(u => u.role === "wolf");
  assert.equal(v.battle.coins.gold, 0);
  assert.equal(wolves.length, 2 * budget.gold);
  assert.equal(new Set(wolves.map(u => u.id)).size, wolves.length);
  assert.deepEqual(wolves[0]!.debug?.hp, profiles.wolf.hp);
  assert.equal(g.apply({ type: "buy", role: "wolf", version: v.version }, 0), 400);
  assert.equal(g.apply({ type: "place", id: wolves[0]!.id, to: v.battle.pillars[0], version: v.version }, 0), 400);
  act(g, { type: "place", id: wolves[0]!.id, to: { x: 4, y: 4 } });
  const start = act(g, { type: "deploy" });
  assert.equal(start.battle.reserve.length, wolves.length - 1);
  assert.equal(start.battle.units.filter(u => u.side === "gold" && u.role === "wolf").length, 1);
});

test("a pillar cannot be ordered onto, and rewind restores terrain and all first-batch recruits", () => {
  const g = untimedPractice();
  placeKing(g, 1, 5);
  for (const [y, role] of ["mercenary", "elf", "samurai", "zombie", "wolf"].entries()) {
    const v = act(g, { type: "buy", role });
    act(g, { type: "place", id: v.battle.reserve.at(-1)!.id, to: { x: 4, y } });
  }
  const start = act(g, { type: "deploy" });
  assert.equal(g.apply({ type: "order", confirm: true, order: { x: 2, y: 5 }, version: start.version }, 0), 400);
  const hold = { type: "order", confirm: true, order: { x: 1, y: 5 } };
  const played = act(g, hold);
  assert.deepEqual(act(g, { type: "rewind" }).battle, start.battle);
  assert.deepEqual(act(g, hold).battle, played.battle);
});

test("practice can recruit a necromancer and rewind a raise without disclosing corpse details", () => {
  // Reproduce the original encounter with knights at H5 and G2, archer H6 and healer I3.
  const draws = [spendDraw(4), recruitDraw("knight"), recruitDraw("knight"), recruitDraw("archer"),
    recruitDraw("healer"), 20.5/33, 6.5/32, 23.5/31, 11.5/30];
  const g = untimedPractice(false, () => draws.shift()!);
  for (const [role, x, y] of [["knight", 4, 1], ["necromancer", 3, 3]] as const) {
    const id = act(g, { type: "buy", role }).battle.reserve.at(-1)!.id;
    act(g, { type: "place", id, to: { x, y } });
  }
  let v = act(g, { type: "deploy" });
  const hold = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  for (let turn = 1; turn < 6; turn++) v = act(g, hold);
  const raised = act(g, hold);
  assert.ok(raised.battle.events.some(e => e.kind === "raise"));
  assert.equal(raised.battle.coins.gold, budget.gold - 2);
  assert.equal(square(raised.battle.units.find(u => u.role === "skeleton")!), "D2");
  assert.deepEqual(act(g, { type: "rewind" }).battle, v.battle);
  assert.deepEqual(act(g, hold).battle, raised.battle);
  const shattered = act(g, hold);
  assert.ok(shattered.battle.events.some(e => e.kind === "hit" && e.lethal && e.target.role === "skeleton"));
  assert.deepEqual(shattered.battle.fallen, []);
  assert.deepEqual(act(g, { type: "rewind" }).battle, raised.battle);
  for (let i = 0; i < 10 && !v.battle.result; i++) {
    v = act(g, hold);
    assert.doesNotMatch(JSON.stringify(v), /"(hp|max|slot)":/);
    for (const body of v.battle.fallen) assert.deepEqual(Object.keys(body), ["x", "y"]);
  }
});

test("deployment rejects forgery, enemy squares and overlaps, and supports swapping and benching", () => {
  const g = new Practice();
  const v = act(g, { type: "buy", role: "knight" });
  const id = v.battle.reserve.at(-1)!.id;
  const k = placeKing(g);
  for (const bad of [{ to: { x: 5, y: 1 } }, { to: { x: 1.5, y: 1 } }, { to: { x: 0, y: -1 } },
    { to: { x: 1, y: 3 } }, { to: "withdraw" }, { to: null }, { id: "unknown" },
    { id: king(opening().reserve, "red")!.id }, { type: "deploy", army: [] }]) {
    assert.equal(g.apply({ type: "place", version: k.version, id, to: { x: 0, y: 3 }, ...bad }, 0), 400);
    assert.deepEqual(g.view("", 0), k);
  }
  act(g, { type: "place", id, to: { x: 0, y: 1 } });
  const swapped = act(g, { type: "place", id, to: { x: 1, y: 3 } });
  assert.equal(square(king(swapped.battle.units, "gold")!), "A2");
  const benched = act(g, { type: "place", id, to: null });
  assert.equal(benched.battle.reserve[0]?.id, id);
  assert.equal(benched.battle.coins.gold, budget.gold - 1);
});

test("rewinding a stalemate leaves withdrawal locked throughout a quiet battle", () => {
  const g = new Practice(false, 0, () => 0, { ...untimedSettings, startingCoins: { gold: 0, red: 0 } });
  const start = act(g, { type: "deploy" });
  const hold = { type: "order", confirm: true, order: king(start.battle.units, "gold")! };
  assert.equal(start.battle.inactiveTurns, 0);
  for (let count = 1; count < 12; count++) {
    const v = act(g, hold);
    assert.equal(v.battle.inactiveTurns, count);
    assert.equal(v.battle.result, undefined);
  }
  const end = act(g, hold);
  assert.equal(end.battle.inactiveTurns, 12);
  const recorded = g.replay!;
  assert.equal(recorded.turns.length, 12);
  assert.deepEqual(end.battle.result, { winner: null, reason: "stalemate", final: true });
  assert.equal(g.apply({ type: "next", version: end.version }, 0), 400);
  assert.equal(act(g, { type: "rewind" }).battle.inactiveTurns, 11);
  assert.ok(!g.replay);
  assert.equal(g.apply({ type: "order", confirm: true, order: "withdraw", version: g.view("", 0).version }, 0), 400);
  assert.deepEqual(act(g, hold).battle, end.battle);
  assert.deepEqual(g.replay!.turns, recorded.turns);
  assert.notEqual(g.replay!.id, recorded.id);
});

test("unlimited orders stay editable until confirmed, even on the coast and after rewind", () => {
  const g = new Practice(false, 0, () => 0, { ...untimedSettings, coast: 0 });
  const start = act(g, { type: "deploy" });
  const surrender = { type: "order", order: "withdraw" };
  assert.equal(g.apply({ ...surrender, version: start.version, confirm: "false" }, 0), 400);
  const pending = act(g, surrender);
  assert.equal(pending.queued, "withdraw");
  assert.deepEqual(g.view("", 60000).battle, start.battle);
  const step = { type: "order", order: { x: 1, y: 3 } };
  const revised = act(g, step, 60000);
  assert.deepEqual(revised.queued, step.order);
  assert.deepEqual(revised.battle, start.battle);
  const confirmed = act(g, { ...step, confirm: true }, 90000);
  assert.equal(confirmed.battle.turn, 2);
  assert.equal(confirmed.queued, null);
  assert.equal(square(king(confirmed.battle.units, "gold")!), "B4");
  assert.equal(g.apply({ ...step, confirm: true, version: revised.version }, 90000), 409);
  assert.equal(act(g, { type: "rewind" }, 91000).queued, null);
  assert.equal(act(g, { ...surrender, confirm: true }, 92000).battle.result?.reason, "sea");
  assert.deepEqual(g.replay!.turns.map(t => t.events.map(e => e.kind)), [["withdraw"]]);
});

test("an early confirmation commits the latest choice once and leaves a full clock after playback", () => {
  const g = new Practice(false, 0, () => 0);
  const before = act(g, { type: "deploy" });
  const hold = { type: "order", order: { x: 0, y: 3 }, confirm: true };
  const start = act(g, hold, 100);
  assert.equal(start.battle.events[0]!.kind, "hold");
  assert.equal(start.awaitingPlayback, true);
  assert.equal(g.apply({ ...hold, version: before.version }, 101), 409);
  assert.equal(g.apply({ ...hold, version: start.version }, 101), 400);
  assert.equal(act(g, { type: "ready" }, 1000).remaining, WINDOW_MS);
  act(g, { type: "order", order: { x: 0, y: 2 } }, 1100);
  const end = act(g, { type: "order", order: { x: 1, y: 3 }, confirm: true }, 1200);
  assert.equal(square(king(end.battle.units, "gold")!), "B4");
  assert.equal(end.queued, null);
  assert.equal(end.remaining, null);
  assert.equal(end.awaitingPlayback, true);
  assert.deepEqual(g.view("", 15000), end);
});

test("confirmation at the deadline cannot replace the last queued order or play another turn", () => {
  const g = new Practice(false, 0, () => 0);
  act(g, { type: "deploy" });
  const { version } = act(g, { type: "order", order: { x: 1, y: 3 } }, 100);
  assert.equal(g.apply({ type: "order", order: "withdraw", confirm: true, version }, WINDOW_MS), 409);
  const v = g.view("", WINDOW_MS);
  assert.equal(v.battle.turn, 2);
  assert.equal(square(king(v.battle.units, "gold")!), "B4");
  assert.equal(v.battle.result, undefined);
});

test("a default arrow swap waits five seconds, replays as one action and rewinds both pieces", () => {
  const g = new Practice(false, 0, () => 0);
  placeKing(g);
  const ally = act(g, { type: "buy", role: "healer" }).battle.reserve.at(-1)!;
  act(g, { type: "place", id: ally.id, to: { x: 0, y: 3 } });
  const start = act(g, { type: "deploy" });
  assert.equal(start.remaining, WINDOW_MS);
  const before = start.battle;
  const order = kingOrder(king(before.units, "gold")!, "ArrowLeft", "ArrowLeft", new Set());
  assert.deepEqual(order, { x: 0, y: 3 });
  const pending = act(g, { type: "order", order });
  assert.deepEqual(pending.queued, order);
  assert.deepEqual(pending.battle, before);
  const after = g.view("", WINDOW_MS).battle;
  assert.equal(after.events[0]!.kind, "swap");
  assert.equal(square(king(after.units, "gold")!), "A4");
  assert.equal(square(after.units.find(u => u.id === ally.id)!), "B4");
  assert.deepEqual(after.events.reduce(afterEvent, before.units), after.units);
  assert.doesNotMatch(JSON.stringify(after.events[0]), /"hp"|"slot"|"max"/);
  assert.deepEqual(act(g, { type: "rewind" }, WINDOW_MS).battle, before);
});

test("placement expiry deploys only the missing king, closest to home, without resetting purchases", () => {
  const g = new Practice(false, 500, Math.random);
  const end = 500 + DEPLOY_MS;
  const v = act(g, { type: "buy", role: "knight" }, 800);
  act(g, { type: "place", id: v.battle.reserve.at(-1)!.id, to: { x: 0, y: 3 } }, 1000);
  act(g, { type: "buy", role: "healer" }, 2000);
  const last = g.view("", end - 1);
  assert.equal(last.placementRemaining, 1);
  assert.equal(g.apply({ type: "buy", role: "knight", version: last.version }, end), 409);
  const start = g.view("", end);
  assert.equal(start.deploying, false);
  assert.equal(start.remaining, WINDOW_MS);
  assert.equal(start.battle.coins.gold, budget.gold - 2);
  assert.equal(square(king(start.battle.units, "gold")!), "A3");
  assert.deepEqual(start.battle.reserve.map(u => u.role), ["healer"]);
  assert.equal(g.apply({ type: "place", id: start.battle.reserve[0]!.id, to: { x: 2, y: 3 }, version: start.version }, end), 400);
});

test("AFK placement, a full rear file and a manually placed king all end with one king", () => {
  const empty = new Practice().view("", DEPLOY_MS);
  assert.equal(empty.battle.coins.gold, budget.gold);
  assert.equal(square(king(empty.battle.units, "gold")!), "A4");
  const full = new Practice();
  for (let y = 0; y < 7; y++) {
    const v = act(full, { type: "buy", role: "archer" });
    act(full, { type: "place", id: v.battle.reserve.at(-1)!.id, to: { x: 0, y } });
  }
  assert.equal(square(king(full.view("", DEPLOY_MS).battle.units, "gold")!), "B4");
  const manual = new Practice();
  placeKing(manual, 4, 5);
  const deployed = manual.view("", DEPLOY_MS);
  assert.deepEqual(deployed.battle.units.filter(u => u.side === "gold").map(square), ["E6"]);
});

test("royal sleep skips one command, then restores control and the full clock, including after rewind", () => {
  for (const settings of [untimedSettings, DEFAULT_SETTINGS]) {
    const draws = [0, recruitDraw("fairy")];
    const g = new Practice(false, 0, () => draws.shift() ?? 0, settings);
    placeKing(g, 4, 0);
    const start = act(g, { type: "deploy" });
    assert.equal(g.apply({ type: "advance", version: start.version }, 0), 400);
    const order = { type: "order", order: { x: 4, y: 0 } };
    act(g, { ...order, confirm: !settings.orderSeconds });
    const sleep = g.view("", WINDOW_MS);
    assert.ok(king(sleep.battle.units, "gold")?.asleep);
    assert.equal(sleep.remaining, null);
    assert.equal(sleep.queued, null);
    assert.equal(sleep.awaitingPlayback, false);
    assert.equal(g.apply({ ...order, version: sleep.version }, WINDOW_MS), 400);
    assert.deepEqual(g.view("", 60000), sleep);
    const again = act(g, { type: "advance" }, 60000);
    assert.deepEqual(again.battle.events.map(e => e.kind), ["hold", "wake", "hold"]);
    assert.equal(again.awaitingPlayback, !!settings.orderSeconds);
    assert.equal(king(again.battle.units, "gold")?.asleep, undefined);
    assert.doesNotMatch(JSON.stringify(again), /sleepResistant/);
    assert.deepEqual(again.battle.events.reduce(afterEvent, sleep.battle.units), again.battle.units);
    assert.equal(g.apply({ type: "advance", version: sleep.version }, 60000), 409);
    assert.equal(g.apply({ type: "advance", version: again.version }, 60000), 400);
    if (settings.orderSeconds) assert.equal(act(g, { type: "ready" }, 60000).remaining, WINDOW_MS);
    assert.deepEqual(act(g, { type: "rewind" }, 60000).battle, sleep.battle);
    assert.deepEqual(act(g, { type: "advance" }, 60000).battle, again.battle);
    const move = act(g, { type: "order", confirm: true, order: { x: 4, y: 1 } }, 60000);
    assert.deepEqual(move.battle.events.map(e => e.kind), ["move", "hold", "sleep"]);
  }
});

test("a Ghost borrows the King during playback without taking away the next command window", () => {
  for (const settings of [untimedSettings, DEFAULT_SETTINGS]) {
    const draws = [0, recruitDraw("ghost")];
    const g = new Practice(false, 0, () => draws.shift() ?? 0, settings);
    placeKing(g, 4, 0);
    const start = act(g, { type: "deploy" });
    const order = { type: "order", order: { x: 4, y: 0 } };
    act(g, { ...order, confirm: !settings.orderSeconds });
    const freed = g.view("", WINDOW_MS);
    assert.deepEqual(freed.battle.events.map(e => e.kind), ["hold", "hold", "possess", "hold", "eject"]);
    assert.equal(freed.awaitingPlayback, !!settings.orderSeconds);
    assert.equal(freed.remaining, null);
    assert.deepEqual(king(freed.battle.units, "gold"), king(start.battle.units, "gold"));
    assert.deepEqual(freed.battle.events.reduce(afterEvent, start.battle.units), freed.battle.units);
    assert.doesNotMatch(JSON.stringify(freed), /"(possession|roleState|slot)":/);
    assert.equal(g.apply({ type: "advance", version: freed.version }, WINDOW_MS), 400);
    if (settings.orderSeconds) assert.equal(act(g, { type: "ready" }, 20000).remaining, WINDOW_MS);
    assert.deepEqual(act(g, { type: "rewind" }, 20000).battle, start.battle);
    assert.deepEqual(act(g, { ...order, confirm: true }, 21000).battle, freed.battle);
  }
});

test("an enemy Knight and Ghost can capture the player King in the same order, then rewind", () => {
  const draws = [spendDraw(2), recruitDraw("knight"), recruitDraw("ghost"), .6, .15];
  const g = new Practice(false, 0, () => draws.shift() ?? 0,
    { ...untimedSettings, width: 6, height: 5, obstacles: 0 });
  placeKing(g, 2, 4);
  act(g, { type: "deploy" });
  for (const x of [3, 4]) act(g, { type: "order", confirm: true, order: { x, y: 4 } });
  const before = g.view("", 0).battle;
  const order = { type: "order", confirm: true, order: { x: 5, y: 3 } };
  const end = act(g, order);
  assert.deepEqual(end.battle.events.slice(-2).map(e => e.kind), ["possess", "capture"]);
  assert.deepEqual(end.battle.result, { final: true, winner: "red", reason: "capture" });
  assert.deepEqual(end.battle.events.reduce(afterEvent, before.units), end.battle.units);
  assert.equal(g.apply({ type: "next", version: end.version }, 0), 400);
  assert.deepEqual(act(g, { type: "rewind" }).battle, before);
  assert.deepEqual(act(g, order).battle, end.battle);
});

test("last valid order wins. Playback takes none of the next five seconds", () => {
  const g = new Practice(false, 0, () => 0);
  placeKing(g);
  act(g, { type: "deploy" });
  const order = { type: "order", order: { x: 0, y: 2 } };
  act(g, order, 100);
  const second = { ...order, order: { x: 2, y: 3 } };
  const { version } = act(g, second, 300);
  assert.equal(g.apply({ type: "order", version, order: { x: 9, y: 9 } }, 400), 400);
  assert.deepEqual(g.view("", WINDOW_MS - 1).queued, second.order);
  assert.equal(g.apply({ ...order, version }, WINDOW_MS), 409);
  const after = g.view("", WINDOW_MS);
  assert.equal(after.queued, null);
  assert.equal(king(after.battle.units, "gold")?.x, 2);
  assert.ok(after.awaitingPlayback);
  assert.equal(after.remaining, null);
  assert.equal(g.apply({ ...order, version: after.version }, 6000), 400);
  assert.deepEqual(g.view("", 20000), after);
  assert.equal(g.apply({ type: "ready", version: after.version }, 20000), 200);
  assert.equal(g.view("", 20000).remaining, WINDOW_MS);
  assert.equal(g.view("", 25000).battle.turn, 3);
  assert.equal(king(g.view("", 25000).battle.units, "gold")?.x, 2);
});

test("rewind restores initiative, reserves, coins and pools for an untimed branch", () => {
  const g = new Practice(true, 0, () => 0);
  act(g, { type: "buy", role: "archer" });
  placeKnight(g);
  const opening = act(g, { type: "deploy" });
  for (const confirm of [false, true]) {
    assert.equal(g.apply({ type: "order", order: "withdraw", confirm, version: opening.version }, 0), 400);
  }
  assert.equal(g.view("", 0).queued, null);
  const before = act(g, holdAtHome);
  assert.ok(legal(before.battle, "gold", "withdraw"));
  act(g, { type: "ready" });
  act(g, { type: "order", order: "withdraw" }, 300);
  const end = g.view("", WINDOW_MS);
  assert.equal(end.battle.result?.reason, "withdrawal");
  assert.equal(end.awaitingPlayback, false);
  assert.equal(end.battle.reserve.filter(u => u.side === "gold").length, 2);
  const rewound = act(g, { type: "rewind" }, 9000);
  assert.equal(rewound.remaining, null);
  assert.deepEqual(rewound.battle, before.battle);
  assert.ok(legal(rewound.battle, "gold", "withdraw"));
  const quiet = act(g, { type: "rewind" }, 9100);
  assert.deepEqual(quiet.battle, opening.battle);
  assert.ok(!legal(quiet.battle, "gold", "withdraw"));
  assert.equal(g.apply({ type: "order", order: "withdraw", version: quiet.version }, 9200), 400);
  assert.equal(act(g, { type: "order", confirm: true, order: { x: 1, y: 3 } }, 120000).battle.result, undefined);
});

test("normal responses omit health. Developer mode includes independent pools", () => {
  const g = untimedPractice();
  act(g, { type: "deploy" });
  const v = act(g, { type: "order", confirm: true, order: { x: 1, y: 3 } });
  assert.doesNotMatch(JSON.stringify(v), /"(hp|max|debug|damage|rule|power|hitsTaken)":/);
  const debug = new Practice(true).view("", 0);
  assert.deepEqual(king(debug.battle.reserve, "gold")!.debug?.max, profiles.king.hp);
  const pools = king(debug.battle.reserve, "gold")!.debug!;
  assert.notEqual(pools.max, pools.hp);
});

test("survivors stay fixed. Unspent money and unused reserves carry to the next battle", () => {
  const g = untimedPractice(false, () => 0);
  const veteran = placeKnight(g);
  const spare = act(g, { type: "buy", role: "healer" }).battle.reserve.at(-1)!;
  act(g, { type: "deploy" });
  act(g, holdAtHome);
  act(g, { type: "order", confirm: true, order: "withdraw" });
  const v = act(g, { type: "next" }, 300);
  assert.equal(v.battle.round, 2);
  assert.equal(v.battle.front, -1);
  assert.equal(v.canRewind, false);
  assert.equal(v.placementRemaining, DEPLOY_MS);
  assert.equal(v.battle.coins.gold, budget.gold - 1);
  assert.equal(v.battle.reserve.length, 2);
  assert.equal(square(v.battle.units.find(u => u.id === veteran)!), "F1");
  for (const to of [null, { x: 1, y: 1 }]) {
    assert.equal(g.apply({ type: "place", id: veteran, to, version: v.version }, 301), 400);
  }
  assert.equal(g.apply({ type: "place", id: spare.id, to: { x: 3, y: 1 }, version: v.version }, 301), 400);
  assert.equal(g.apply({ type: "place", id: spare.id, to: { x: 3, y: 2 }, version: v.version }, 301), 400);
  const placed = act(g, { type: "place", id: spare.id, to: { x: 0, y: 2 } }, 302);
  assert.equal(placed.battle.units.find(u => u.id === spare.id)!.activation, 2);
  assert.equal(act(g, { type: "buy", role: "healer" }, 303).battle.coins.gold, budget.gold - 2);
});

function advanceKnights(rows: number[]) {
  const g = new Practice(false, 0, () => 0, {
    ...untimedSettings, coast: 5, obstacles: 0, startingCoins: { gold: rows.length, red: 0 },
  });
  for (const y of rows) {
    const id = act(g, { type: "buy", role: "knight" }).battle.reserve.at(-1)!.id;
    act(g, { type: "place", id, to: { x: 4, y } });
  }
  return g;
}

test("the practice king spends its levy to stand against two Knights in the next battle", () => {
  const g = advanceKnights([3, 4]);
  const hold = { type: "order", confirm: true, order: { x: 0, y: 3 } };
  act(g, { type: "deploy" });
  for (let i = 0; i < 6; i++) act(g, hold);
  const next = act(g, { type: "next" }).battle;
  assert.equal(next.front, 4);
  assert.equal(next.mobilization.red.levy, 4);
  assert.ok(next.units.every(u => u.side === "gold"));
  const start = act(g, { type: "deploy" }).battle;
  assert.equal(start.coins.red, 3);
  assert.equal(square(start.units.find(u => u.side === "red" && u.role === "knight")!), "F1");
  for (let i = 0; i < 3; i++) assert.equal(act(g, hold).battle.result, undefined);
});

test("an outnumbered practice king yields ground under pressure, then runs out of coast", () => {
  const g = advanceKnights([3, 4]);
  // The knights must make contact. The second advance is clamped to one column.
  for (const [front, reason] of [[4, "withdrawal"], [5, "withdrawal"], [5, "sea"]] as const) {
    let { battle } = act(g, { type: "deploy" });
    const hold = { type: "order", confirm: true, order: king(battle.units, "gold")! };
    battle = act(g, hold).battle;
    assert.equal(battle.result, undefined);
    while (!battle.result && battle.turn <= 12) battle = act(g, hold).battle;
    assert.equal(battle.front, front);
    assert.deepEqual(battle.result, { winner: "gold", reason, final: reason === "sea" });
    if (reason === "withdrawal") {
      const next = act(g, { type: "next" }).battle;
      assert.equal(next.mobilization.red.columns, front === 4 ? 5 : 2);
      assert.equal(next.mobilization.red.levy, front === 4 ? 4 : 1);
    }
  }
});

test("repeated retreats reach the coast, then lose at sea, without a deployment dead end", () => {
  const g = untimedPractice(false, () => 0);
  for (let i = 0; i <= COAST; i++) {
    let { battle } = act(g, { type: "deploy" });
    while (!battle.result && !legal(battle, "gold", "withdraw")) battle = act(g, holdAtHome).battle;
    const v = act(g, { type: "order", confirm: true, order: "withdraw" });
    if (v.battle.result?.final) break;
    assert.equal(v.battle.result?.reason, "withdrawal");
    act(g, { type: "next" });
  }
  const v = g.view("", 0);
  assert.equal(v.battle.front, -COAST);
  assert.deepEqual(v.battle.result, { winner: "red", reason: "sea", final: true });
  assert.equal(g.apply({ type: "next", version: v.version }, 0), 400);
});

test("practice difficulty belongs to the war and command-line presets remain optional", async t => {
  for (const preset of [undefined, smart]) {
    const server = createApp(preset);
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    t.after(() => server.close());
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const root = "http://127.0.0.1:" + address.port;
    const api = root + "/api/practice";
    const create = (difficulty?: unknown, playerSide?: unknown) => fetch(api, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ settings: untimedSettings, difficulty, playerSide }),
    });
    for (const path of ["/", "/?debug=1"]) {
      const html = await (await fetch(root + path)).text();
      assert.equal(html.includes('id="difficulty" data-preset'), !!preset);
    }
    for (const invalid of [null, false, "smart", "__proto__", ["hard"], { level: "easy" }]) {
      assert.equal((await create(invalid)).status, 400);
    }
    assert.equal((await create("custom")).status, preset ? 201 : 400);
    const initial = await (await create()).json() as View;
    assert.equal(initial.playerSide, "gold");
    for (const invalid of [null, false, "spectator", ["red"]]) {
      assert.equal((await create("easy", invalid)).status, 400);
    }
    const red = await (await create(undefined, "red")).json() as View;
    assert.equal(red.playerSide, "red");
    assert.deepEqual(red.battle.coins, { red: budget.red });
    assert.equal(initial.difficulty, preset ? "custom" : "easy");
    const hard = await (await create("hard")).json() as View;
    const easy = await (await create("easy")).json() as View;
    assert.deepEqual(hard.battle, easy.battle);
    for (const [game, difficulty] of [[easy, "easy"], [hard, "hard"]] as const) {
      const url = api + "/" + game.id;
      assert.equal(game.difficulty, difficulty);
      const started = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ type: "deploy", version: 0 }) });
      assert.equal((await started.json() as View).difficulty, difficulty);
      assert.equal((await (await fetch(url)).json() as View).difficulty, difficulty);
    }
  }
});

test("HTTP serves only published assets and rejects malformed, oversized and duplicate orders", async t => {
  const server = createApp();
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const root = "http://127.0.0.1:" + address.port;
  for (const path of ["/", "/client/main.js", "/icons.svg", "/style.css", "/shared/board.js",
    "/client/playback.js", "/client/setup.js", "/shared/settings.js", "/client/audio.js", "/client/commands.js", "/favicon.svg", "/?debug=1"]) {
    const res = await fetch(root + path);
    assert.equal(res.status, 200);
    const contents = await res.text();
    assert.ok(contents.length > 100);
    if (path === "/favicon.svg") {
      assert.match(res.headers.get("content-type")!, /^image\/svg\+xml/);
      assert.match(contents, /<svg /);
    }
    if (path === "/" || path === "/?debug=1") {
      assert.match(contents, /rel="icon"[^>]*href="\/favicon\.svg"/);
      assert.match(res.headers.get("content-security-policy")!, /default-src 'self'/);
    }
  }
  assert.equal((await fetch(root + "/server/main.ts")).status, 404);
  const scripts = ["/client/main.js"];
  for (const path of scripts) {
    const res = await fetch(root + path);
    assert.equal(res.status, 200, path + " is imported by the browser but not served");
    for (const [, specifier] of (await res.text()).matchAll(/\bfrom\s+["'](\.[^"']+)["']/g)) {
      const next = new URL(specifier!, root + path).pathname;
      if (!scripts.includes(next)) scripts.push(next);
    }
  }
  const post = (url: string, body: string) => fetch(url, {
    method: "POST", headers: { "content-type": "application/json" }, body,
  });
  const base = root + "/api/practice";
  const settings = { ...untimedSettings, width: 8, height: 5, coast: 0, deploySeconds: 0,
    obstacles: 7, startingCoins: { gold: 17, red: 0 } };
  for (const invalid of ["bad", "[]", "null", '{"settings":{}}', JSON.stringify({ settings: { ...settings, width: 9 } })]) {
    assert.equal((await post(base, invalid)).status, 400);
  }
  assert.equal((await post(base, "x".repeat(5000))).status, 413);
  const created = await post(base, JSON.stringify({ settings }));
  assert.equal(created.status, 201);
  const custom = await created.json() as View;
  assert.deepEqual(custom.battle.settings, settings);
  assert.equal(custom.placementRemaining, null);
  assert.equal(custom.battle.pillars.length, 7);
  assert.deepEqual(custom.battle.coins, { gold: 17 });
  assert.equal((await post(base + "/" + custom.id, JSON.stringify({ type: "timer", version: 0, timed: true }))).status, 400);
  for (const module of ["game", "rules", "tactics", "traits", "stats", "deployment", "effects"]) {
    assert.equal((await fetch(root + "/shared/" + module + ".js")).status, 404);
  }
  const debug = await (await post(base + "?debug=1", "{}")).json() as View;
  assert.ok(debug.battle.reserve[0]?.debug);
  assert.deepEqual(debug.battle.units, []);
  assert.deepEqual(debug.battle.coins, { gold: budget.gold });
  const game = await (await post(base, "{}")).json() as View;
  const url = base + "/" + game.id;
  assert.equal((await post(url, "bad")).status, 400);
  assert.equal((await post(url, "x".repeat(5000))).status, 413);
  assert.equal((await post(url, JSON.stringify({ type: "deploy", version: 0 }))).status, 200);
  const body = JSON.stringify({ type: "order", version: 1, order: { x: 1, y: 3 } });
  assert.equal((await post(url, body)).status, 200);
  const stale = await post(url, body);
  assert.equal(stale.status, 409);
  const pending = await stale.json() as View;
  assert.equal(pending.battle.turn, 1);
  assert.deepEqual(pending.queued, { x: 1, y: 3 });
  assert.equal(pending.battle.settings.orderSeconds, 5);
});
