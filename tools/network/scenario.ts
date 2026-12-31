import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
import { readReplay } from "../../client/read-replay.js";
import { automaticKing, king, type Side } from "../../shared/board.js";
import type { Command, PlayerMatchView, PublicMatchView, RoomMessage, View } from "../../shared/protocol.js";
import { DEFAULT_SETTINGS } from "../../shared/settings.js";
import { Loopback, Peer } from "./loopback.js";

// Keep the war reproducible. Both sides fight at the centre, hold their
// Kings on the coast, then Red surrenders on the last scripted turn.
const settings = { ...DEFAULT_SETTINGS, coast: 0, actionMs: 100, obstacles: 0 };
const ranks = ["knight", "samurai", "pikemen", "mercenary", "knight", "guard",
  "archer", "elf", "healer", "monk", "squire", "archer"] as const;
export const defaults = { rooms: 3, spectators: 1, turns: 3, followers: 4, goldMs: 20, redMs: 250,
  dropMs: 1000, practice: 1, downloads: 0 };
export type Options = typeof defaults;

type Probe = { rttMs: number; windowMs: number };
type Recovery = { resumeMs: number; advanced: boolean };

function command(view: PlayerMatchView, input: Command) {
  return { type: "command", war: 1, command: { ...input, phaseId: view.phaseId, sequence: view.sequence } };
}

function player(view: PublicMatchView, side: Side): PlayerMatchView {
  assert.ok("playerSide" in view && view.playerSide === side, "Wrong player snapshot.");
  return view as PlayerMatchView;
}

async function deploy(peer: Peer, side: Side, count: number) {
  let view = player((await peer.read("state")).view, side);
  async function edit(input: { type: "buy"; role: typeof ranks[number] } |
      { type: "place"; id: string; to: { x: number; y: number } }) {
    await peer.send(command(view, input));
    const next = player((await peer.read("state")).view, side);
    assert.equal(next.phase, "deployment");
    assert.equal(next.sequence, view.sequence + 1);
    assert.ok(next.battle.units.every(u => u.side === side), "Opponent's placement became visible.");
    view = next;
  }
  for (let i = 0; i < count; i++) {
    await edit({ type: "buy", role: ranks[i]! });
    const id = view.battle.reserve.at(-1)!.id;
    const depth = Math.floor(i / 6);
    await edit({ type: "place", id, to: { x: side === "gold" ? 4 - depth : 5 + depth, y: 1 + i % 6 } });
  }
  await peer.send(command(view, { type: "deploy" }));
}

async function watch(peer: Peer) {
  const playback = [];
  while (true) {
    const { view } = await peer.read("state");
    assert.ok(!("sequence" in view) && !("queued" in view), "Spectator received a private seat.");
    if (view.phase === "deployment") assert.equal(view.battle.units.length + view.battle.reserve.length, 0);
    if (view.phase === "playback") playback.push(view.battle);
    if (view.phase === "finished") return { playback, key: view.replayKey };
  }
}

async function play(side: Side, peer: Peer, options: Options, resume?: () => Promise<Peer>, onTurn?: () => void) {
  const samples: Probe[] = [];
  const playback = [];
  let recovery: Recovery | undefined;
  let pending: Extract<RoomMessage, { type: "state" }> | undefined;
  await deploy(peer, side, options.followers);
  while (true) {
    const message = pending ?? await peer.read("state");
    pending = undefined;
    const view = player(message.view, side);
    if (view.phase === "playback") playback.push(view.battle);
    if (view.phase === "finished") {
      assert.equal(view.battle.result?.reason, "sea");
      assert.equal(view.battle.result?.winner, "gold");
      assert.ok(view.replayKey);
      return { samples, recovery, playback, key: view.replayKey };
    }
    if (view.phase !== "orders" || view.locked) continue;
    assert.ok(view.deadline !== null);
    const { x, y } = king(view.battle.units, side)!;
    const order = side === "red" && view.battle.turn === options.turns ? "withdraw" : { x, y };
    const draft = { type: "order", order } as const;
    onTurn?.();
    const sent = performance.now();
    await peer.send(command(view, draft));
    const echo = await peer.read("state");
    const acknowledged = player(echo.view, side);
    assert.equal(acknowledged.phaseId, view.phaseId, "Order missed its phase.");
    assert.deepEqual(acknowledged.queued, order);
    // Both clock values come from the server. This measures time still
    // usable after a prompt draft reaches it, without clock synchronization.
    samples.push({ rttMs: performance.now() - sent, windowMs: view.deadline - echo.now });

    if (resume && !recovery && options.dropMs) {
      await peer.drop();
      await wait(options.dropMs);
      const start = performance.now();
      peer = await resume();
      const snapshot = await peer.read("state");
      const restored = player(snapshot.view, side);
      recovery = { resumeMs: performance.now() - start, advanced: restored.phaseId > view.phaseId };
      if (recovery.advanced) {
        // The deadline can pass offline. The server uses the draft. Never
        // re-submit it in a later phase, or wait for a snapshot already read.
        pending = snapshot;
        continue;
      }
      assert.equal(restored.phaseId, view.phaseId);
      assert.equal(restored.sequence, acknowledged.sequence);
      assert.equal(restored.deadline, view.deadline);
      assert.deepEqual(restored.queued, order);
      // Let the accepted draft stand if confirmation could arrive too late.
      if (view.deadline - snapshot.now < options.redMs + 100) continue;
    }
    await peer.send(command(acknowledged, { ...draft, confirm: true }));
  }
}

export async function room(net: Loopback, index: number, options: Options, onTurn?: () => void) {
  const name = "Network trial " + index;
  const ip = (id: number) => "192.0.2." + (index * 12 + id);
  const gold = await net.open(ip(1), options.goldMs, {
    type: "create", name, settings, playerSide: "gold", player: "Gold", password: "",
  });
  const { code } = await gold.read("seat");
  const red = await net.open(ip(2), options.redMs, { type: "join", code, player: "Red", password: "" });
  const { token } = await red.read("seat");
  const audience = await Promise.all(Array.from({ length: options.spectators }, async (_, i) => {
    const fan = await net.open(ip(i + 3), 0, { type: "watch", code, player: "Fan", password: "" });
    assert.equal((await fan.read("room")).side, "spectator");
    return fan;
  }));
  await red.send({ type: "ready", revision: 1, ready: true });
  while (!(await gold.read("room")).info.ready) { /* wait for the guest */ }
  async function resume() {
    const fresh = await net.open(ip(2), options.redMs, { type: "resume", code, token });
    const ticket = await fresh.read("seat");
    assert.ok(ticket.side === "red" && ticket.code === code && ticket.token === token, "Seat recovery failed.");
    return fresh;
  }
  await gold.send({ type: "start", revision: 1 });
  const [a, b, fans] = await Promise.all([play("gold", gold, options, undefined, onTurn), play("red", red, options, resume),
    Promise.all(audience.map(watch))]);
  assert.ok(a.key === b.key, "Players received different recordings.");
  assert.equal(a.playback.length, options.turns);
  // Only the first playback can be missed, and only while disconnected.
  const skipped = a.playback.length - b.playback.length;
  assert.ok(skipped === 0 || (skipped === 1 && b.recovery?.advanced));
  assert.deepEqual(b.playback, a.playback.slice(skipped));
  assert.equal(a.samples.length, options.turns);
  assert.equal(b.samples.length, options.turns);
  for (const fan of fans) {
    assert.ok(fan.key === a.key, "Spectator missed the recording.");
    assert.deepEqual(fan.playback, a.playback);
  }
  return { gold: a.samples, red: b.samples, recovery: b.recovery,
    async download() {
      const start = performance.now();
      const file = await net.post(ip(1), "/api/replay", { key: a.key });
      const ms = performance.now() - start;
      const war = await readReplay(new Blob([file]));
      assert.equal(war.name, name);
      assert.deepEqual(war.turns.map(turn => turn.events), a.playback.map(turn => turn.events));
      assert.equal(war.end.result.reason, "sea");
      return { ms, bytes: file.length };
    } };
}

// Send a real order to a Hard Practice game on each Gold order window
// and during the download wave. Serialize commands within each session.
export async function practice(net: Loopback, index: number) {
  const ip = "198.51.100." + (index + 1);
  let view: View;
  const samples: number[] = [];
  async function send(input: Command) {
    const data = await net.post(ip, "/api/practice/" + view.id, { version: view.version, ...input });
    view = JSON.parse(data.toString());
  }
  async function begin() {
    const data = await net.post(ip, "/api/practice", {
      settings: { ...DEFAULT_SETTINGS, orderSeconds: 0, deploySeconds: 0 }, difficulty: "hard",
    }, view?.id);
    view = JSON.parse(data.toString());
    await send({ type: "deploy" });
  }
  await begin();
  let busy = Promise.resolve();
  return {
    turn() {
      busy = busy.then(async () => {
        if (view.battle.result) await begin();
        const k = king(view.battle.units, "gold")!;
        const start = performance.now();
        await send(automaticKing(k) ? { type: "advance" } :
          { type: "order", order: { x: k.x, y: k.y }, confirm: true });
        samples.push(performance.now() - start);
      });
      // The runner awaits the chain after the final wave, even on error.
      void busy.catch(() => {});
    },
    async results() { await busy; return samples; },
  };
}
