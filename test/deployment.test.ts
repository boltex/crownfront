import assert from "node:assert/strict";
import { test } from "node:test";
import { dropAt, placementAt, ReserveSelection } from "../client/commands.js";
import { Practice } from "../server/practice.js";
import { at } from "../shared/board.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import type { Command } from "../shared/protocol.js";

test("a one-column retreat reserves the last square for the king and leaves extra recruits in reserve", () => {
  const game = new Practice(false, 0, () => 0, { ...DEFAULT_SETTINGS, orderSeconds: 0, obstacles: 0, height: 5 });
  function send(command: Command) {
    assert.equal(game.apply({ ...command, version: game.view("", 0).version }, 0), 200);
    return game.view("", 0).battle;
  }
  const knight = send({ type: "buy", role: "knight" }).reserve.at(-1)!;
  send({ type: "place", id: knight.id, to: { x: 4, y: 0 } });
  send({ type: "deploy" });
  send({ type: "order", order: { x: 0, y: 2 }, confirm: true });
  send({ type: "order", order: "withdraw", confirm: true });
  const next = send({ type: "next" });
  const king = next.reserve[0]!;
  assert.ok(placementAt(next, { x: 1, y: 0 }, king.id));
  assert.equal(placementAt(next, { x: 2, y: 0 }, king.id), undefined);
  for (let i = 0; i < 9; i++) {
    const id = send({ type: "buy", role: "elf" }).reserve.at(-1)!.id;
    send({ type: "place", id, to: { x: i % 2, y: Math.floor(i / 2) } });
  }
  const full = send({ type: "buy", role: "wolf" });
  const id = full.reserve.at(-1)!.id;
  const last = { x: 1, y: 4 };
  assert.equal(placementAt(full, last, id), undefined);
  assert.ok(placementAt(full, last, king.id));
  const placed = at(full.units, { x: 0, y: 0 })!;
  assert.deepEqual(dropAt(full, placed, last), { type: "place", id: placed.id, to: last });
  assert.equal(game.apply({ type: "place", id, to: last, version: game.view("", 0).version }, 0), 400);
  const start = game.view("", DEFAULT_SETTINGS.deploySeconds * 1000).battle;
  assert.equal(at(start.units, last)?.id, king.id);
  assert.equal(start.reserve.filter(u => u.side === "gold" && u.role === "wolf").length, 2);
});

test("selection continues left across purchases and pieces picked up from the field", () => {
  const game = new Practice();
  let view = game.view("", 0);
  const selection = new ReserveSelection();
  selection.update(view.battle.reserve);
  function send(command: Command) {
    const previous = view.battle.reserve;
    assert.equal(game.apply({ ...command, version: view.version }, 0), 200);
    view = game.view("", 0);
    selection.update(view.battle.reserve, previous);
  }
  function click(x: number, y: number) {
    const command = placementAt(view.battle, { x, y }, selection.id);
    assert.ok(command);
    send(command);
  }

  const king = view.battle.reserve[0]!.id;
  assert.equal(selection.id, king);
  send({ type: "buy", role: "knight" });
  const knight = selection.id;
  send({ type: "buy", role: "wolf" });
  const [first, second] = view.battle.reserve.slice(-2).map(u => u.id);
  assert.equal(selection.id, second);
  selection.update(view.battle.reserve, view.battle.reserve);
  assert.equal(selection.id, second);
  click(3, 3);
  assert.equal(at(view.battle.units, { x: 3, y: 3 })?.id, second);
  assert.equal(selection.id, first);
  click(2, 3);
  assert.equal(at(view.battle.units, { x: 2, y: 3 })?.id, first);
  assert.equal(selection.id, knight);

  // Clicking the occupied square picks up that exact wolf, even with the knight selected.
  click(3, 3);
  assert.equal(at(view.battle.units, { x: 3, y: 3 }), undefined);
  assert.deepEqual(view.battle.reserve.map(u => u.id), [king, knight, second]);
  assert.equal(selection.id, second);
  click(4, 3);
  assert.equal(selection.id, knight);
  click(1, 3);
  assert.equal(selection.id, king);
  click(0, 3);
  assert.equal(selection.id, "");
  assert.equal(placementAt(view.battle, { x: 0, y: 0 }, selection.id), undefined);
  click(0, 3);
  assert.equal(selection.id, king);
  assert.equal(view.battle.coins.gold, DEFAULT_SETTINGS.startingCoins.gold - 2);
});

test("new purchases take priority over older pairs and manual selection overrides the sequence", () => {
  const king = new Practice().view("", 0).battle.reserve[0]!;
  const wolf = (id: string) => ({ ...king, id, role: "wolf" as const });
  const older = [king, wolf("A"), wolf("B")];
  const both = [...older, wolf("C"), wolf("D")];
  const selection = new ReserveSelection();
  selection.update(older);
  assert.equal(selection.id, king.id);
  selection.update(both, older);
  assert.equal(selection.id, "D");
  selection.update(both.slice(0, -1), both);
  assert.equal(selection.id, "C");
  selection.update(older, both.slice(0, -1));
  assert.equal(selection.id, "B");

  selection.update(both, older);
  selection.select("A");
  selection.update(both, both);
  assert.equal(selection.id, "A");
  selection.update(both.filter(u => u.id !== "A"), both);
  assert.equal(selection.id, king.id);
});

test("placing a manually chosen piece moves one icon left and wraps past the king", () => {
  const king = new Practice().view("", 0).battle.reserve[0]!;
  const knight = { ...king, id: "knight", role: "knight" as const };
  const fairy = { ...king, id: "fairy", role: "fairy" as const };
  const wizard = { ...king, id: "wizard", role: "wizard" as const };
  const reserve = [king, knight, fairy, wizard];
  const selection = new ReserveSelection();
  selection.update(reserve);
  selection.select(fairy.id);
  selection.update([king, knight, wizard], reserve);
  assert.equal(selection.id, knight.id);
  selection.update([king, wizard], [king, knight, wizard]);
  assert.equal(selection.id, king.id);

  selection.update(reserve);
  selection.update([knight, fairy, wizard], reserve);
  assert.equal(selection.id, wizard.id);
  selection.update([knight, fairy], [knight, fairy, wizard]);
  assert.equal(selection.id, fairy.id);
});

test("only friendly reserves and movable gold pieces participate in placement", () => {
  const battle = new Practice().view("", 0).battle;
  const king = battle.reserve[0]!;
  const enemy = { ...king, id: "red", side: "red" as const };
  const selection = new ReserveSelection();
  selection.update([enemy, king]);
  assert.equal(selection.id, king.id);
  selection.update([enemy], [enemy, king]);
  assert.equal(selection.id, "");
  battle.units.push({ ...king, id: "fixed", source: "survivor", x: 1, y: 1 }, { ...enemy, x: 2, y: 2 });
  const ally = { ...king, id: "new", role: "monk" as const, x: 0, y: 1 };
  const partner = { ...ally, id: "new2", y: 2 };
  battle.units.push(ally, partner);
  const open = { x: 1, y: 0 };
  for (const fixed of battle.units.slice(0, 2)) assert.equal(dropAt(battle, fixed, open), undefined);
  assert.equal(dropAt(battle, ally, ally), undefined);
  assert.deepEqual(dropAt(battle, ally, open), { type: "place", id: ally.id, to: open });
  const occupied = { x: partner.x, y: partner.y };
  assert.deepEqual(dropAt(battle, ally, occupied), { type: "place", id: ally.id, to: occupied });
  for (const cell of [battle.pillars[0]!, { x: 1, y: 1 }, { x: 2, y: 2 }, { x: 5, y: 3 }]) {
    assert.equal(placementAt(battle, cell, king.id), undefined);
    assert.equal(dropAt(battle, ally, cell), undefined);
  }
});
