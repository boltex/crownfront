import assert from "node:assert/strict";
import { test } from "node:test";
import { parseReplay } from "../client/read-replay.js";
import { outcome } from "../client/replay-files.js";
import { WarRecorder } from "../server/replay.js";
import { easy } from "../server/ai.js";
import type { Opponent } from "../server/opponent.js";
import { Practice } from "../server/practice.js";
import { atSea, breaksStalemate, king, legal, other, square } from "../shared/board.js";
import { buy, place } from "../shared/game.js";
import { DEFAULT_SETTINGS, stalemateLimit } from "../shared/settings.js";
import { runArena } from "../tools/arena/tournament.js";
import { maxSeed, playWar } from "../tools/arena/war.js";

const hold: Opponent = {
  name: "Hold",
  deploy() {}, // Both hosts should auto-place a missing king.
  order: (b, side) => king(b.units, side)!,
};

test("practice can host another opponent without changing its clocks or player commands", () => {
  const red: Opponent = { ...hold, order: () => ({ x: 8, y: 3 }) };
  const game = new Practice(false, 0, Math.random, DEFAULT_SETTINGS, red);
  assert.equal(game.apply({ type: "deploy", version: 0 }, 0), 200);
  const v = game.view("", 0);
  assert.equal(v.remaining, DEFAULT_SETTINGS.orderSeconds * 1000);
  assert.equal(game.apply({ type: "order", version: v.version, order: { x: 0, y: 3 }, confirm: true }, 0), 200);
  assert.equal(square(king(game.view("", 0).battle.units, "red")!), "I4");
});

const withdrawWhenReady: Opponent["order"] = (b, side) =>
  legal(b, side, "withdraw") ? "withdraw" : king(b.units, side)!;

test("Arena keeps purchases private, carries survivors and pays income and levy until the sea", () => {
  const gold: Opponent = {
    ...hold,
    deploy(b, side) {
      if (b.round === 1) {
        buy(b, side, "healer");
        const archer = buy(b, side, "archer")!;
        assert.ok(place(b, side, archer.id, { x: 2, y: 3 }));
      }
    },
    order: withdrawWhenReady,
  };
  const red: Opponent = {
    ...hold,
    deploy(b, side) {
      assert.equal(b.coins.gold, 0);
      assert.ok(b.reserve.every(u => u.side === "red"));
      assert.deepEqual(b.units.map(u => u.role), b.round === 1 ? [] : ["archer", "archer"]);
      if (b.round === 1) assert.ok(place(b, side, buy(b, side, "archer")!.id, { x: 7, y: 3 }));
    },
  };
  const deployments: unknown[] = [];
  const settings = { ...DEFAULT_SETTINGS, coast: 2, startingCoins: { gold: 5, red: 4 }, income: { gold: 1, red: 2 } };
  const war = playWar({
    seed: 1, settings, opponents: { gold, red }, maxTurns: 6,
    onDeployment(b) {
      const archer = b.units.find(u => u.role === "archer" && u.side === "gold")!;
      deployments.push([b.front, b.first, b.coins.gold, b.coins.red, square(archer)]);
      assert.equal(b.reserve[0]!.role, "healer");
    },
  });
  assert.deepEqual(deployments, [[0, "gold", 3, 3, "C4"], [-1, "red", 5, 5, "E4"], [-2, "red", 7, 7, "F4"]]);
  assert.deepEqual(war, { seed: 1, rounds: 3, turns: 6, firstWinner: "red",
    result: { winner: "red", reason: "sea", final: true } });
  const capped = playWar({ seed: 1, settings, opponents: { gold, red }, maxTurns: 5 });
  assert.equal(capped.rounds, 2);
  assert.equal(capped.result, null);
});

test("both Kings choose from the same position before either moves", () => {
  const step: Opponent = {
    ...hold,
    order(b, side) {
      assert.equal(square(king(b.units, other(side))!), side === "red" ? "A4" : "J4");
      return { x: side === "red" ? 8 : 1, y: 3 };
    },
  };
  playWar({ seed: 1, opponents: { gold: step, red: step }, maxTurns: 1,
    onTurn(_before, _orders, after) { assert.deepEqual(after.units.map(square), ["B4", "I4"]); } });
});

test("Easy wars replay independently by seed, including every deployment and order", () => {
  function replay(seed: number) {
    const log: unknown[] = [];
    const war = playWar({ seed,
      onDeployment(b) { log.push(b.units.map(u => [u.side, u.role, u.slot, square(u)])); },
      onTurn(b, orders) { log.push([b.first, orders, b.front]); },
    });
    return { log, war };
  }
  const first = replay(120);
  assert.notDeepEqual(replay(121).log, first.log);
  assert.deepEqual(replay(120), first);
  assert.ok(first.war.result?.final);
});

test("seed 299 finishes without the Kings trading withdrawals before battle is joined", () => {
  let engaged = false;
  const war = playWar({
    seed: 299,
    onDeployment() { engaged = false; },
    onTurn(before, orders, after) {
      for (const side of ["gold", "red"] as const) {
        if (orders[side] === "withdraw" && !atSea(before.front, side, before.settings)) {
          assert.ok(engaged, "A previous turn in this battle must have reset the meter");
        }
      }
      if (after.events.some(breaksStalemate)) engaged = true;
    },
  });
  assert.ok(war.result?.final);
});

test("changing one side's random consumption leaves the other opening intact", () => {
  function openingFor(draws: number) {
    let army: string[] = [];
    const gold: Opponent = { ...hold, deploy(_b, _side, random) {
      for (let i = 0; i < draws; i++) random();
    } };
    playWar({ seed: 40, opponents: { gold, red: easy }, maxTurns: 1,
      onDeployment(b) { army = b.units.filter(u => u.side === "red").map(u => u.role + square(u)); } });
    return army;
  }
  assert.deepEqual(openingFor(0), openingFor(20));
});

test("the turn limit spans battles, excludes unfinished wars and lets a final result on the limit stand", () => {
  const setup = { seed: 20, opponents: { gold: hold, red: hold } };
  const limit = stalemateLimit(DEFAULT_SETTINGS);
  const complete = runArena({ ...setup, maxTurns: limit }, 3);
  assert.equal(complete.draws, 3);
  assert.equal(complete.endings.stalemate, 3);
  assert.equal(complete.averageTurns, limit);
  const stopped = runArena({ ...setup, maxTurns: 2 }, 3);
  assert.equal(stopped.completed, 0);
  assert.equal(stopped.draws, 0);
  assert.equal(stopped.averageTurns, null);
  assert.equal(stopped.longest, null);
  assert.deepEqual(stopped.unfinished, [20, 21, 22]);
});

test("a territorial stalemate counts as a win in Arena and in the saved replay", () => {
  const settings = { ...DEFAULT_SETTINGS, obstacles: 0 };
  const recorder = new WarRecorder(settings, {
    name: "Front", mode: "multiplayer", players: { gold: { name: "A" }, red: { name: "B" } },
  });
  // The Kings meet at midfield. Gold strikes once, Red walks home and withdraws.
  const deploy: Opponent["deploy"] = (b, side) => {
    if (b.round === 1) place(b, side, king(b.reserve, side)!.id, { x: side === "gold" ? 4 : 5, y: 3 });
  };
  const gold: Opponent = { ...hold, deploy, order: b => king(b.units, b.turn === 1 && b.round === 1 ? "red" : "gold")! };
  const red: Opponent = { ...hold, deploy, order(b) {
    const k = king(b.units, "red")!;
    if (b.round > 1 || b.turn === 1) return k;
    return legal(b, "red", "withdraw") ? "withdraw" : { x: k.x + 1, y: k.y };
  } };
  const report = runArena({ seed: 1, settings, opponents: { gold, red },
    onTurn(before, _, after) { recorder.record(before, after); } }, 1);
  assert.equal(report.endings.stalemate, 1);
  assert.equal(report.wins.gold, 1);
  assert.equal(report.draws, 0);
  const replay = parseReplay(recorder.replay);
  assert.equal(replay.end.board.front, 1);
  assert.match(outcome(replay.end.result), /Gold wins on territory/);
  // Older recordings declared every stalemate a draw, even away from midfield.
  replay.end.result = { winner: null, reason: "stalemate", final: true };
  assert.equal(outcome(parseReplay(replay).end.result), "Draw · Stalemate");
});

test("Arena rejects empty runs, invalid limits and overlapping seed ranges", () => {
  assert.throws(() => runArena({ seed: 1 }, 0), RangeError);
  assert.throws(() => playWar({ seed: 1, maxTurns: 0 }), RangeError);
  assert.throws(() => runArena({ seed: maxSeed }, 2), RangeError);
});
