import assert from "node:assert/strict";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { test } from "node:test";
import { afterEvent } from "../client/playback.js";
import { parseReplay, readReplay } from "../client/read-replay.js";
import { ReplayTimeline } from "../client/timeline.js";
import { bouldersAfter, fallenAfter, pillarsAfter } from "../shared/board.js";
import { createApp } from "../server/http.js";
import { Match } from "../server/match.js";
import { visibleBattle } from "../server/player.js";
import { ReplayArchive, WarRecorder } from "../server/replay.js";
import type { View, VisibleBattle } from "../shared/protocol.js";
import { MAX_REPLAY_BYTES, MAX_REPLAY_FILE_BYTES, REPLAY_VERSION } from "../shared/replay.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { playWar } from "../tools/arena/war.js";

test("a complete recording reconstructs public positions across shifts after a JSON round trip", () => {
  const recorder = new WarRecorder(DEFAULT_SETTINGS, {
    name: "Crossing", mode: "practice", players: { gold: { name: "Gold" }, red: { name: "Red" } },
  });
  const expected: VisibleBattle[] = [];
  const war = playWar({ seed: 1, onTurn(before, _, after) {
    recorder.record(before, after);
    expected.push(structuredClone(visibleBattle(after, false)));
  } });
  const replay = recorder.replay!;
  assert.equal(replay.formatVersion, REPLAY_VERSION);
  assert.ok(replay.gameVersion && Number.isFinite(Date.parse(replay.startedAt)) && Number.isFinite(Date.parse(replay.finishedAt)));
  assert.deepEqual(replay.settings, DEFAULT_SETTINGS);
  assert.deepEqual(replay.end.result, war.result);
  assert.equal(replay.turns.length, war.turns);
  assert.equal(replay.turns.filter(t => t.withdrawal).length, war.rounds - 1);
  const json = JSON.stringify(replay);
  assert.doesNotMatch(json, /"(hp|max|debug|armour|identity|coin|possession|sleepResistant|roleState|slot|activation)":/);
  const copy = parseReplay(JSON.parse(json));
  for (const [index, turn] of copy.turns.entries()) {
    const { settings, events, result, ...board } = expected[index]!;
    const end = turn.withdrawal ?? (index === war.turns - 1 ? copy.end : undefined);
    assert.deepEqual(turn.events, events);
    assert.deepEqual(turn.events.reduce(afterEvent, turn.start.units), board.units);
    assert.deepEqual(end?.result, result);
    assert.deepEqual(end?.board ?? copy.turns[index + 1]!.start, board);
  }
});

test("seeking from the end reproduces every action and battle opening without changing the recording", () => {
  const recorder = new WarRecorder(DEFAULT_SETTINGS, {
    name: "Timeline", mode: "multiplayer", players: { gold: { name: "A" }, red: { name: "B" } },
  });
  playWar({ seed: 1, onTurn(start, _, after) { recorder.record(start, after); } });
  const replay = recorder.replay!;
  const original = structuredClone(replay);
  const timeline = new ReplayTimeline(replay);
  assert.deepEqual(timeline.frame(timeline.last), replay.end.board);
  assert.deepEqual(timeline.frame(0), replay.turns[0]!.start);
  assert.equal(timeline.battles.length, replay.end.board.round);
  for (let i = replay.turns.length - 1; i >= 0; i--) {
    const { start, events, withdrawal } = replay.turns[i]!;
    const offset = timeline.starts[i]!;
    assert.deepEqual(timeline.frame(offset), start);
    if (start.turn === 1) assert.equal(timeline.battles[start.round - 1], offset);
    const end = offset + events.length;
    if (withdrawal) {
      assert.deepEqual(timeline.frame(end), withdrawal.board);
      assert.equal(timeline.step(end, 1), end + 1);
      assert.equal(timeline.step(end + 1, -1), end);
    } else if (end < timeline.last) {
      assert.equal(timeline.step(end, 1), end + 2);
      assert.equal(timeline.step(end + 1, -1), end - 1);
    }
    let { units, fallen, pillars, boulders } = start;
    for (const [j, event] of events.entries()) {
      const pos = offset + j + 1;
      assert.equal(timeline.locate(pos).action, j + 1);
      units = afterEvent(units, event);
      const shifted = event.kind === "shift" ? withdrawal?.board : undefined;
      fallen = shifted?.fallen ?? fallenAfter(fallen, event);
      pillars = shifted?.pillars ?? pillarsAfter(pillars, event);
      boulders = shifted?.boulders ?? bouldersAfter(boulders, event);
      const frame = timeline.frame(pos);
      assert.deepEqual(frame.units, units);
      assert.deepEqual(frame.pillars, pillars);
      assert.deepEqual(frame.boulders, boulders);
      assert.deepEqual(frame.fallen.map(c => [c.x, c.y]).sort(), fallen.map(c => [c.x, c.y]).sort());
    }
  }
  assert.equal(timeline.step(0, -1), 0);
  assert.equal(timeline.step(timeline.last, 1), timeline.last);
  assert.deepEqual(replay, original);
});

test("forfeits have a final frame, even before any actions or during a private deployment", () => {
  for (const now of [0, 45_000, 55_000]) {
    const match = new Match({ ...DEFAULT_SETTINGS, deploySeconds: 45, orderSeconds: 5 });
    match.advanceTo(now);
    match.awardForfeit("gold");
    const replay = parseReplay(match.replay);
    const timeline = new ReplayTimeline(replay);
    assert.deepEqual(timeline.battles, [0]);
    assert.equal(timeline.locate(timeline.last).turn, undefined);
    assert.deepEqual(timeline.frame(timeline.last), replay.end.board);
    if (!now) assert.deepEqual(timeline.frame(0).units, []);
    assert.equal(timeline.last > 0, now > 50_000);
  }
});

test("HTTP Practice records a public war even with debug on and replaces an abandoned ending", async t => {
  const app = createApp();
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(() => app.close());
  const address = app.address();
  assert.ok(address && typeof address === "object");
  const base = "http://127.0.0.1:" + address.port + "/api/practice";
  async function post(path: string, input: object) {
    const response = await fetch(base + path, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(input),
    });
    assert.ok(response.ok);
    return await response.json() as View;
  }
  const settings = { ...DEFAULT_SETTINGS, coast: 0, orderSeconds: 0, startingCoins: { gold: 0, red: 0 } };
  const { id } = await post("?debug=1", { settings });
  const play = (version: number, command: object) => post("/" + id, { version, ...command });
  const start = await play(0, { type: "deploy" });
  assert.ok(start.battle.units[0]!.debug);
  const draft = await play(start.version, { type: "order", order: { x: 1, y: 3 } });
  assert.ok(!draft.replayKey);
  assert.deepEqual(app.replays.ids, []);
  const surrender = { type: "order", order: "withdraw", confirm: true };
  const end = await play(draft.version, surrender);
  const first = app.replays.get(app.replays.ids[0]!)!;
  assert.equal(first.mode, "practice");
  assert.equal(first.players.red.difficulty, "easy");
  assert.deepEqual(first.turns.map(t => t.events), [end.battle.events]);
  assert.doesNotMatch(JSON.stringify(first), /"(debug|hp|max|queued|version)":/);
  assert.ok(!JSON.stringify(first).includes(id));
  assert.ok(!JSON.stringify(end).includes(first.id));
  const download = (key: string) => fetch("http://127.0.0.1:" + address.port + "/api/replay", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }),
  });
  assert.equal((await download(id)).status, 404);
  assert.equal((await download(first.id)).status, 404);
  assert.ok(end.replayKey);
  const file = await download(end.replayKey);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition")!, /attachment.*\.cfr/);
  const imported = await readReplay(await file.blob());
  assert.deepEqual(imported, first);
  assert.ok(!JSON.stringify(imported).includes(end.replayKey));
  const rewind = await play(end.version, { type: "rewind" });
  assert.equal((await download(end.replayKey)).status, 404);
  assert.ok(!rewind.replayKey);
  assert.deepEqual(app.replays.ids, []);
  const second = await play(rewind.version, { type: "order", order: { x: 0, y: 3 }, confirm: true });
  await play(second.version, surrender);
  assert.equal(app.replays.ids.length, 1);
  const replacement = app.replays.get(app.replays.ids[0]!)!;
  assert.notEqual(replacement.id, first.id);
  assert.equal(replacement.turns.length, 2);
  assert.deepEqual(replacement.turns[0]!.events, second.battle.events);
});

test("the importer rejects malformed, oversized and unsupported files", async () => {
  const blob = (text: string) => new Blob([new Uint8Array(gzipSync(text))]);
  await assert.rejects(readReplay(new Blob(["broken"])), /unpack/i);
  await assert.rejects(readReplay(blob("{")), /read/i);
  await assert.rejects(readReplay(blob('{"formatVersion":1234}')), /unsupported/i);
  await assert.rejects(readReplay(blob('{"formatVersion":1}')), /invalid/i);
  await assert.rejects(readReplay(new Blob([new Uint8Array(MAX_REPLAY_FILE_BYTES + 1)])), /8 MiB/);
  await assert.rejects(readReplay(blob(" ".repeat(MAX_REPLAY_BYTES + 1))), /32 MiB/);
});

test("a file must have valid nested snapshots, event shapes and a continuous timeline", () => {
  const match = new Match(DEFAULT_SETTINGS);
  match.advanceTo(300_000);
  const valid = match.replay!;
  assert.deepEqual(parseReplay(valid), valid);
  function invalid(edit: (copy: typeof valid) => void) {
    const copy = structuredClone(valid);
    edit(copy);
    assert.throws(() => parseReplay(copy), /invalid/);
  }
  invalid(w => w.turns.splice(1, 1));
  invalid(w => w.turns[0]!.start.units[0]!.x = -1);
  invalid(w => Object.assign(w.turns[0]!.start.units[0]!, { debug: {} }));
  invalid(w => Object.assign(w.turns[0]!.events[0]!, { kind: "lightning", hits: [{}] }));
  invalid(w => Object.assign(w.turns[0]!.events[0]!, { kind: "constructor" }));
  invalid(w => Object.assign(w.end.result, { reason: "withdrawal" }));
  invalid(w => Object.assign(w, { token: "private" }));
  invalid(w => w.end.board.turn++);
  invalid(w => w.end.duringDeployment = true);
});

test("completed wars have detached reads and the archive evicts the oldest first", () => {
  const archive = new ReplayArchive();
  for (let i = 0; i < 65; i++) {
    const match = new Match(DEFAULT_SETTINGS, 0, { name: "War " + i, gold: "A", red: "B" }, archive);
    match.awardForfeit("red");
    match.awardForfeit("gold");
  }
  assert.equal(archive.ids.length, 64);
  const oldest = archive.get(archive.ids[0]!)!;
  assert.equal(oldest.name, "War 1");
  oldest.players.gold.name = "Changed";
  assert.equal(archive.get(oldest.id)!.players.gold.name, "A");
  const latest = archive.get(archive.ids.at(-1)!)!;
  assert.equal(latest.name, "War 64");
  assert.equal(latest.end.result.winner, "red");
});
