import assert from "node:assert/strict";
import { test } from "node:test";
import { defaults } from "../tools/network/scenario.js";
import { distribution, runTrial, validate } from "../tools/network/trial.js";

test("network trials enforce online capacity and a bounded workload before starting a host", () => {
  for (const options of [{ rooms: 0 }, { rooms: 12, spectators: 7 }, { turns: 7 }, { redMs: 1.2 },
    { dropMs: -1 }, { practice: 17 }, { followers: 13 }, { goldMs: NaN }]) {
    assert.throws(() => validate({ ...defaults, ...options }));
  }
  validate({ ...defaults, rooms: 12, spectators: 6 });
  assert.equal(distribution([]), null);
  assert.deepEqual(distribution([30, 10, 40, 20]), { count: 4, min: 10, p50: 20, p95: 40, max: 40 });
});

test("two network wars preserve private orders through reconnect and verify spectator playback and files",
  { timeout: 20_000 }, async () => {
    const result = await runTrial({ ...defaults, rooms: 2, followers: 1, turns: 2, goldMs: 0, redMs: 40,
      dropMs: 100, downloads: 1 });
    assert.equal(result.wars, 2);
    assert.equal(result.spectators, 2);
    assert.equal(result.gold.rttMs?.count, 4);
    assert.equal(result.red.windowMs?.count, 4);
    assert.ok(result.red.windowMs!.min > 0 && result.red.windowMs!.max <= 5000);
    assert.equal(result.resumeMs?.count, 2);
    assert.equal(result.advancedWhileOffline, 0);
    assert.equal(result.replayMs?.count, 2);
    assert.equal(result.arenaMs?.count, 2);
    assert.ok(result.arenaTurns > 0);
    assert.ok(result.replayBytes > 0);
    assert.equal(result.practiceMs?.count, 3);
    assert.ok(result.server.peakRssMiB > 0);
    assert.ok(result.server.cpuPercent >= 0);
    assert.doesNotMatch(JSON.stringify(result), /token|password|replayKey/);
  });

test("an offline Red King's accepted surrender resolves at the deadline and survives a late reconnect",
  { timeout: 20_000 }, async () => {
    const result = await runTrial({ ...defaults, rooms: 1, followers: 0, spectators: 0, practice: 0,
      turns: 1, goldMs: 0, redMs: 0, dropMs: 5300 });
    assert.equal(result.advancedWhileOffline, 1);
    assert.equal(result.resumeMs?.count, 1);
    assert.equal(result.replayMs?.count, 1);
    assert.equal(result.practiceMs, null);
  });
