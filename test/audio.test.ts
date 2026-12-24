import assert from "node:assert/strict";
import { test } from "node:test";
import { cueFor, SAMPLE_RATE, synthesize } from "../client/audio.js";
import { eventDuration, PlaybackGate } from "../client/playback.js";
import type { Event, Piece } from "../shared/board.js";

const actor: Piece = { id: "gold0", side: "gold", role: "king", x: 0, y: 3 };
const target: Piece = { id: "red1", side: "red", role: "knight", x: 1, y: 3 };
const to = { x: 1, y: 2 };
const events: Event[] = [
  { kind: "hold", actor },
  { kind: "move", actor, to },
  { kind: "move", actor: target, to },
  { kind: "move", actor: { ...actor, role: "wolf" }, to },
  { kind: "move", actor: { ...actor, role: "fairy" }, to },
  { kind: "move", actor: { ...actor, role: "ghost" }, to },
  { kind: "touch", actor: { ...actor, role: "ghost" }, target, to },
  { kind: "possess", actor: { ...actor, role: "ghost" }, target },
  { kind: "eject", actor: target, ghost: { ...actor, role: "ghost", source: "recruit" }, banked: false },
  { kind: "sleep", actor: { ...actor, role: "fairy" }, target },
  { kind: "charge", actor: { ...actor, role: "witch" }, to },
  { kind: "cooldown", actor: { ...actor, role: "witch" }, to },
  { kind: "polymorph", actor: { ...actor, role: "witch" }, ally: { ...actor, role: "wolf" }, enemy: target },
  { kind: "wake", actor: target },
  { kind: "hit", actor, target },
  { kind: "hit", actor: { ...actor, role: "wolf" }, target },
  { kind: "hit", actor: { ...actor, role: "pikemen" }, target },
  { kind: "devour", actor: { ...actor, role: "ghoul" }, target: to },
  { kind: "convert", actor: { ...actor, role: "zombie" }, target, zombie: { ...target, side: "gold", role: "zombie" } },
  { kind: "sweep", actor: { ...actor, role: "samurai" }, hits: [{ target, lethal: false }] },
  { kind: "lightning", actor: { ...actor, role: "wizard" }, hits: [{ from: { x: 0, y: 3 }, target, lethal: false }] },
  { kind: "transform", actor: { ...actor, role: "barbarian" }, role: "berserker" },
  { kind: "hit", actor: { ...actor, role: "archer" }, target },
  { kind: "hit", actor, target: { ...target, role: "skeleton" }, lethal: true },
  { kind: "cast", actor: { ...actor, role: "sorcerer" }, target },
  { kind: "raise", actor: { ...actor, role: "necromancer" }, target: { ...target, side: "gold", role: "skeleton" } },
  { kind: "heal", actor: { ...actor, role: "healer" }, target },
  { kind: "heal", actor: { ...actor, role: "shaman" }, target },
  { kind: "equip", actor: { ...actor, role: "squire" }, target },
  { kind: "hold", actor: { ...actor, role: "flagbearer" } },
  { kind: "withdraw", actor },
  { kind: "shift", gain: -1, banked: [], lost: [] },
];

test("each action has a distinct audible cue that decays before the next action", () => {
  assert.equal(new Set(events.map(cueFor)).size, events.length);
  for (const event of events) {
    for (const replay of [false, true]) {
      const duration = eventDuration(event, replay);
      assert.equal(duration, event.kind === "shift" ? 500 : replay ? 800 : 400);
      const samples = synthesize(cueFor(event), duration);
      assert.equal(samples.length, duration / 1000 * SAMPLE_RATE);
      assert.equal(samples[0], 0);
      assert.ok(samples.some(v => Math.abs(v) > .04));
      assert.ok(samples.every(v => Math.abs(v) < 1));
      assert.ok(samples.slice(-100).every(v => v === 0));
    }
  }
});

test("arrow, blade and pike impacts track the spark in normal and slow playback", () => {
  for (const cue of ["bow", "blade", "thrust"] as const) {
    for (const duration of [100, 200, 300, 400, 800, 1600]) {
      const samples = synthesize(cue, duration);
      const arrival = samples.length * .6;
      assert.ok(samples.slice(arrival - 100, arrival).every(v => v === 0));
      assert.ok(samples.slice(arrival, arrival + 500).some(v => Math.abs(v) > .1));
    }
  }
});

test("each falling crown gets twice the selected action duration, including in replay", () => {
  const fall = { kind: "kingFall", actor } as const;
  assert.equal(eventDuration(fall, false), 800);
  for (const duration of [100, 400, 800]) {
    assert.equal(eventDuration(fall, false, duration), duration * 2);
    assert.equal(eventDuration(fall, true, duration), duration * 4);
  }
});

test("paused playback steps exactly one action and resumes continuously", async () => {
  const gate = new PlaybackGate();
  const controller = new AbortController();
  assert.equal(await gate.wait(controller.signal), true);
  gate.pause();
  let advanced = false;
  const first = gate.wait(controller.signal).then(result => { advanced = result; });
  await Promise.resolve();
  assert.equal(advanced, false);
  gate.step();
  await first;
  assert.equal(advanced, true);
  const second = gate.wait(controller.signal);
  gate.resume();
  assert.equal(await second, true);
  assert.equal(await gate.wait(controller.signal), true);
});

test("skipping paused playback releases the pending action without advancing", async () => {
  const gate = new PlaybackGate();
  const controller = new AbortController();
  gate.pause();
  const pending = gate.wait(controller.signal);
  controller.abort();
  assert.equal(await pending, false);
  assert.equal(await gate.wait(controller.signal), false);
});
