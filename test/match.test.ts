import assert from "node:assert/strict";
import { test } from "node:test";
import { Match, RESULT_MS } from "../server/match.js";
import { king, square, type Cell, type Order, type Side } from "../shared/board.js";
import { buy, deployKing, nextBattle, opening, place, resolve, type Battle } from "../shared/game.js";
import { eventDuration, type Command, type MatchCommand } from "../shared/protocol.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";

const untimed = { ...DEFAULT_SETTINGS, deploySeconds: 0, orderSeconds: 0, obstacles: 0 };
const goldHome = { x: 0, y: 3 }, redHome = { x: 9, y: 3 };
const deploy = { type: "deploy" } as const;
const confirm = (order: Order) => ({ type: "order", order, confirm: true } as const);

function request(match: Match, side: Side, command: Command) {
  const { phaseId, sequence } = match.view(side);
  return { phaseId, sequence, ...command };
}

function send(match: Match, side: Side, command: Command) {
  const input = request(match, side, command);
  assert.equal(match.apply(side, input), 200, JSON.stringify(input));
  return match.view(side);
}

function endPhase(match: Match) {
  const { deadline } = match.view();
  assert.ok(deadline !== null);
  match.advanceTo(deadline);
  return match.view();
}

function placeKing(match: Match, side: Side, to: Cell) {
  const id = king(match.view(side).battle.reserve, side)!.id;
  send(match, side, { type: "place", id, to });
}

function begin(match: Match) {
  send(match, "gold", deploy);
  send(match, "red", deploy);
  assert.equal(match.view().phase, "orders");
}

test("two seats deploy privately, play through a front shift and finish the same war as resolve()", () => {
  const settings = { ...untimed, coast: 1, income: { gold: 2, red: 1 } };
  const match = new Match(settings);
  let reference = opening(settings);
  const empty = match.view();
  const redBefore = match.view("red");
  const squire = buy(reference, "gold", "squire")!;
  const knight = buy(reference, "gold", "knight")!;
  send(match, "gold", { type: "buy", role: "squire" });
  send(match, "gold", { type: "buy", role: "knight" });
  function deployUnit(u: Battle["units"][number], x: number, y: number) {
    assert.ok(place(reference, u.side, u.id, { x, y }));
    send(match, u.side, { type: "place", id: u.id, to: { x, y } });
  }
  deployUnit(squire, 3, 3);
  deployUnit(knight, 4, 3);
  assert.deepEqual(match.view("red"), redBefore);
  const goldBefore = match.view("gold");
  buy(reference, "red", "wolf");
  const wolves = reference.reserve.filter(u => u.role === "wolf");
  send(match, "red", { type: "buy", role: "wolf" });
  deployUnit(wolves[1]!, 5, 3);
  deployUnit(wolves[0]!, 5, 4);
  assert.deepEqual(match.view("gold"), goldBefore);
  assert.deepEqual(match.view(), empty);
  assert.deepEqual(empty.battle.coins, {});
  assert.deepEqual(empty.battle.reserve, []);
  assert.deepEqual(goldBefore.battle.units.map(u => [u.role, u.activation]), [["squire", 1], ["knight", 2]]);
  assert.deepEqual(match.view("red").battle.units.map(u => [u.id, u.activation]),
    [[wolves[1]!.id, 1], [wolves[0]!.id, 2]]);

  function reveal() {
    deployKing(reference, "gold");
    deployKing(reference, "red");
    begin(match);
    assert.deepEqual(match.view("red").battle, match.view("gold").battle);
    assert.deepEqual(match.view().battle.coins, reference.coins);
    assert.ok(match.view().battle.units.every(u => !u.activation && !u.debug));
  }
  function turn(gold: Order, red: Order) {
    const before = match.view();
    send(match, "red", confirm(red));
    send(match, "gold", confirm(gold));
    reference = resolve(reference, { gold, red });
    const playback = match.view();
    assert.equal(playback.phase, "playback");
    assert.deepEqual(playback.playbackFrom, { ...before.battle, events: [] });
    assert.deepEqual(playback.battle.events, reference.events);
    assert.deepEqual(playback.battle.result, reference.result);
    assert.deepEqual(match.view("red").battle, playback.battle);
    assert.deepEqual(match.view("gold").battle, playback.battle);
    assert.equal(endPhase(match).phase, reference.result ? "result" : "orders");
  }
  reveal();
  turn(goldHome, redHome);
  turn(goldHome, "withdraw");
  assert.equal(reference.result?.reason, "withdrawal");
  const next = endPhase(match);
  const unfinished = match.replay;
  assert.equal(unfinished, undefined);
  assert.equal(next.phase, "deployment");
  assert.equal(next.battle.front, 1);
  assert.equal(next.battle.round, 2);
  assert.ok(next.battle.units.length > 0 && next.battle.units.every(u => u.source === "survivor"));
  assert.deepEqual(next.battle.events, []);
  reference = nextBattle(reference);
  assert.deepEqual(match.view("red").battle.coins, { red: reference.coins.red });
  assert.deepEqual(match.view("gold").battle.coins, { gold: reference.coins.gold });
  assert.equal(next.battle.mobilization.red.levy, 1);
  reveal();
  turn(goldHome, "withdraw");
  const finished = endPhase(match);
  assert.equal(finished.phase, "finished");
  assert.deepEqual(finished.battle.result, { winner: "gold", final: true, reason: "sea" });
  assert.equal(finished.deadline, null);
  const replay = match.replay;
  assert.ok(replay);
  assert.equal(replay.mode, "multiplayer");
  assert.deepEqual(replay.turns.map(t => [t.start.round, t.start.turn]), [[1, 1], [1, 2], [2, 1]]);
  assert.equal(replay.turns[1]!.withdrawal?.board.front, 1);
  assert.equal(replay.turns[1]!.withdrawal?.result.reason, "withdrawal");
  assert.deepEqual(replay.turns[2]!.events, finished.battle.events);
  assert.deepEqual(replay.end.result, finished.battle.result);
  assert.deepEqual(replay.end.board.units, finished.battle.units);
  match.advanceTo(1_000_000);
  assert.deepEqual(match.view(), finished);
  assert.deepEqual(match.replay, replay);
});

test("private sequences tolerate interleaved purchases and reject duplicates, foreign edits and locked changes", () => {
  const match = new Match(untimed);
  const red = request(match, "red", { type: "buy", role: "wolf" });
  const purchase: MatchCommand = { type: "buy", role: "knight", phaseId: red.phaseId, sequence: 0 };
  assert.equal(match.apply("gold", purchase), 200);
  assert.equal(match.apply("gold", purchase), 409);
  assert.equal(match.apply("red", red), 200);
  const gold = match.view("gold");
  assert.equal(gold.battle.coins.gold, untimed.startingCoins.gold - 1);
  const id = gold.battle.reserve.at(-1)!.id;
  assert.equal(match.apply("red", request(match, "red", { type: "place", id, to: redHome })), 400);
  assert.equal(match.apply("red", { ...request(match, "red", deploy), army: [] }), 400);
  assert.equal(match.apply("spectator", purchase), 403);
  assert.deepEqual(match.view("gold"), gold);
  const before = match.view("red");
  const lock = request(match, "gold", deploy);
  assert.equal(match.apply("gold", lock), 200);
  assert.equal(match.apply("gold", lock), 409);
  assert.equal(match.apply("gold", request(match, "gold", { type: "buy", role: "knight" })), 409);
  assert.deepEqual(match.view("red"), before);
  send(match, "red", deploy);
  assert.equal(match.apply("gold", lock), 409);
  assert.equal(match.view().phase, "orders");
});

test("revisions and locks stay private, stale confirmations cannot resolve a later turn", () => {
  const match = new Match(untimed);
  begin(match);
  const red = match.view("red");
  const publicBoard = match.view();
  const step = { x: 1, y: 3 };
  send(match, "gold", { type: "order", order: step });
  step.x = 9;
  assert.deepEqual(match.view("gold").queued, { x: 1, y: 3 });
  const lock = request(match, "gold", confirm(goldHome));
  assert.equal(match.apply("gold", lock), 200);
  assert.equal(match.apply("gold", lock), 409);
  assert.deepEqual(match.view("gold").queued, goldHome);
  assert.equal(match.view("gold").locked, true);
  assert.deepEqual(match.view("red"), red);
  assert.deepEqual(match.view(), publicBoard);
  const last = request(match, "red", confirm(redHome));
  assert.equal(match.apply("red", last), 200);
  assert.equal(match.apply("red", last), 409);
  assert.equal(match.view().battle.turn, 2);
  assert.deepEqual(match.view().battle.events.map(e => e.kind), ["hold", "hold"]);
  for (const type of ["advance", "ready", "rewind", "next", "deploy"] as const) {
    assert.equal(match.apply("red", request(match, "red", { type })), 400);
  }
  const next = endPhase(match);
  assert.equal(match.apply("red", last), 409);
  assert.equal(match.view("red").queued, null);
  assert.equal(match.view("red").locked, false);
  assert.deepEqual(match.view(), next);
  match.advanceTo(100_000);
  assert.deepEqual(match.view(), next);
});

test("deadlines auto-place Kings, resolve the latest accepted choice and start the next clock after playback", () => {
  const match = new Match({ ...DEFAULT_SETTINGS, deploySeconds: 15, orderSeconds: 2, actionMs: 100 }, 100);
  const late = request(match, "gold", { type: "buy", role: "knight" });
  assert.equal(match.apply("gold", late, 15100), 409);
  const start = match.view();
  assert.equal(start.deadline, 17100);
  assert.equal(square(king(start.battle.units, "red")!), "J4");
  assert.equal(square(king(start.battle.units, "gold")!), "A4");
  send(match, "red", { type: "order", order: redHome });
  send(match, "red", { type: "order", order: { x: 8, y: 3 } });
  assert.equal(match.apply("red", request(match, "red", confirm(goldHome))), 400);
  assert.equal(match.apply("red", request(match, "red", confirm(redHome)), 17100), 409);
  const playback = match.view();
  assert.equal(playback.deadline, 17300);
  assert.equal(square(king(playback.battle.units, "red")!), "I4");
  assert.equal(square(king(playback.battle.units, "gold")!), "A4");
  match.advanceTo(18000);
  assert.equal(match.view().deadline, 19300);
  match.advanceTo(22000);
  assert.equal(match.view().battle.turn, 4);
  assert.equal(match.view().deadline, 23700);
  assert.throws(() => match.advanceTo(18000), RangeError);
});

test("early confirmations close timed windows and an unattended war reaches a draw without either browser", () => {
  const match = new Match(DEFAULT_SETTINGS);
  match.advanceTo(1000);
  begin(match);
  assert.equal(match.view().deadline, 1000 + DEFAULT_SETTINGS.orderSeconds * 1000);
  match.advanceTo(2000);
  send(match, "gold", confirm(goldHome));
  send(match, "red", confirm(redHome));
  assert.equal(match.view().deadline, 2000 + 2 * DEFAULT_SETTINGS.actionMs);
  match.advanceTo(200_000);
  assert.equal(match.view().phase, "finished");
  assert.equal(match.view().battle.result?.reason, "stalemate");
  const replay = match.replay!;
  assert.equal(replay.end.result.reason, "stalemate");
  assert.equal(replay.turns.length, match.view().battle.turn - 1);
  assert.ok(replay.turns.every(t => t.events.length === 2));
});

test("a sleeping King auto-locks and two sleeping Kings play one forced turn with its own playback", () => {
  for (const both of [false, true]) {
    const match = new Match(untimed);
    for (const side of ["gold", "red"] as const) {
      const x = side === "gold" ? 4 : 5;
      placeKing(match, side, { x, y: 3 });
      if (both || side === "gold") {
        const fairy = send(match, side, { type: "buy", role: "fairy" }).battle.reserve[0]!;
        send(match, side, { type: "place", id: fairy.id, to: { x, y: 2 } });
      }
    }
    begin(match);
    send(match, "gold", confirm({ x: 4, y: 3 }));
    send(match, "red", confirm({ x: 5, y: 3 }));
    const first = match.view().battle.events;
    const after = endPhase(match);
    if (!both) {
      assert.equal(after.phase, "orders");
      assert.equal(match.view("red").locked, true);
      assert.equal(match.apply("red", request(match, "red", confirm(redHome))), 409);
      send(match, "gold", confirm({ x: 4, y: 3 }));
    }
    const forced = match.view();
    assert.equal(forced.phase, "playback");
    assert.equal(forced.battle.turn, 3);
    assert.equal(forced.battle.events.filter(e => e.kind === "wake").length, both ? 2 : 1);
    assert.equal(endPhase(match).phase, "orders");
    assert.equal(match.view("red").locked, false);
    match.awardForfeit("red");
    assert.deepEqual(match.replay!.turns.map(t => t.events), [first, forced.battle.events]);
  }
});

test("public snapshots are detached, omit hidden health and cadaver data and share royal playback timing", () => {
  const match = new Match(untimed);
  placeKing(match, "gold", { x: 4, y: 3 });
  placeKing(match, "red", { x: 5, y: 3 });
  begin(match);
  let now = 0;
  for (let turn = 0; turn < 100; turn++) {
    send(match, "gold", confirm({ x: 5, y: 3 }));
    send(match, "red", confirm({ x: 4, y: 3 }));
    const playback = match.view();
    const events = playback.battle.events;
    now += events.reduce((total, event) => total + eventDuration(event, false, untimed.actionMs), 0);
    assert.equal(playback.deadline, now);
    match.advanceTo(now);
    if (playback.battle.result) {
      assert.ok(events.some(e => e.kind === "kingFall"));
      assert.deepEqual(Object.keys(playback.battle.fallen[0]!).sort(), ["x", "y"]);
      assert.doesNotMatch(JSON.stringify(playback), /"(hp|max|identity|coin|debug|roleState|slot|sequence|locked|queued)":/);
      assert.equal(match.view().deadline, now + RESULT_MS);
      playback.battle.events.length = 0;
      playback.battle.mobilization.gold.columns = 0;
      assert.ok(match.view().battle.events.length);
      assert.ok(match.view().battle.mobilization.gold.columns);
      assert.equal(endPhase(match).phase, "finished");
      const replay = match.replay!;
      assert.ok(replay.turns.at(-1)!.events.some(e => e.kind === "kingFall"));
      assert.deepEqual(replay.end.board.fallen, playback.battle.fallen);
      assert.doesNotMatch(JSON.stringify(replay), /"(hp|max|identity|coin|debug|roleState|slot|sequence|locked|queued)":/);
      return;
    }
  }
  assert.fail("The duel never ended");
});
