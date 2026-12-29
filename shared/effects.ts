import { at, atSea, bouldersAfter, cadaversAfter, inside, other, owner, pillarsAfter, same } from "./board.js";
import type { Cadaver, Cell, Event, Piece, Role, Side } from "./board.js";
import { createUnit, nextSlot, resetHealth, shiftFront } from "./deployment.js";
import type { Battle, Unit } from "./game.js";
import type { Pools } from "./protocol.js";
import { boulderDamage, promotion } from "./rules.js";
import type { Decision } from "./rules.js";
import { fieldCells } from "./settings.js";
import * as stats from "./stats.js";
import { distanceSquared } from "./tactics.js";
import { traits } from "./traits.js";

const channels = [0, 1, 2, 3] as const;

// Copy only the public fields at the instant the event occurs.
const piece = (u: Piece): Piece => ({
  id: u.id, side: u.side, role: u.role, x: u.x, y: u.y,
  ...(u.role === "king" && owner(u) !== u.side && { possessed: true }),
});

export function wake(b: Battle, unit: Unit, cause?: "hit" | "polymorph") {
  delete unit.asleep;
  unit.sleepResistant = true;
  b.events.push({ kind: "wake", actor: piece(unit), ...(cause && { cause }) });
}

// Deaths and raises must be visible to the very next activation, including
// an extra action granted by a sorcerer in this same turn.
function record(b: Battle, event: Event, details?: { casualties?: readonly Unit[]; revivedBody?: Cadaver }) {
  b.events.push(event);
  b.fallen = cadaversAfter(b.fallen, event, {
    identify(p) {
      const unit = details?.casualties?.find(u => u.id === p.id);
      const side = owner(unit ?? p);
      const coin = unit?.coin && (p.role !== "king" || b.coins[side] > 0);
      return { identity: { side, role: p.role }, ...(coin && { coin: true }) };
    },
    revivedBody: details?.revivedBody,
  });
  b.pillars = pillarsAfter(b.pillars, event);
  b.boulders = bouldersAfter(b.boulders, event);
  // The attack already removed the king and left a body. Give each fallen
  // crown its own playback beat without spending another activation.
  const hits = "hits" in event ? event.hits : event.kind === "hit" ? [event] : [];
  for (const { target, lethal } of hits) {
    if (lethal && target.role === "king") b.events.push({ kind: "kingFall", actor: target });
    // Record the whole attack before any wakes, even for a chain or sweep.
    // A hit counts even if armour absorbed all the damage.
    if (!lethal) {
      const sleeper = b.units.find(u => u.id === target.id && u.asleep);
      if (sleeper) wake(b, sleeper, "hit");
    }
  }
}

// Armour travels with the form, even when two pieces of the same race swap.
// Polymorph leaves wounds, maxima and coins with the original piece.
function changeForm(unit: Unit, role: Role, armour: Unit["armour"]) {
  if (armour) unit.armour = armour;
  else delete unit.armour;
  if (unit.role === role) return;
  unit.role = role;
  delete unit.roleState;
}

// Change form in place so pending activations, initiative and worn armour survive.
function checkPromotion(battle: Battle, unit: Unit) {
  const role = promotion(unit, battle.settings);
  if (!role) return;
  record(battle, { kind: "transform", actor: piece(unit), role });
  changeForm(unit, role, unit.armour);
  resetHealth(unit);
}

// A host that dies takes its Ghost with it. Ejection restores the host's
// allegiance. Use board order to break equal distances.
function eject(b: Battle, host: Unit) {
  const { ghost } = host.possession!;
  const actor = piece(host);
  host.side = other(host.side);
  delete host.possession;
  const cell = fieldCells(b.settings).filter(c => !at(b.units, c) && !at(b.pillars, c))
    .sort((a, c) => distanceSquared(host, a) - distanceSquared(host, c))[0];
  if (cell) {
    ghost.x = cell.x;
    ghost.y = cell.y;
    b.units.push(ghost);
  } else {
    b.reserve.push(ghost);
  }
  record(b, { kind: "eject", actor, ghost: { ...piece(ghost), source: ghost.source }, banked: !cell });
}

function withdraw(b: Battle, actor: Unit) {
  // A possessed King has crossed the captor's rear edge. Capture ends
  // the war immediately, even on the coast or on the final controlled action.
  if (actor.role === "king" && actor.possession) {
    record(b, { kind: "capture", actor: piece(actor) });
    b.units = b.units.filter(u => u !== actor);
    b.result = { winner: actor.side, reason: "capture", final: true };
    return;
  }
  // Settle allegiances before the front is calculated or reserves are banked.
  if (actor.role === "king") {
    for (const host of b.units.filter(u => u.possession)) eject(b, host);
  } else if (actor.possession) {
    // A host that reaches the exit joins the Ghost's roster permanently.
    const { ghost } = actor.possession;
    actor.slot = nextSlot(b, actor.side);
    delete actor.possession;
    ghost.x = actor.x;
    ghost.y = actor.y;
    b.reserve.push(ghost);
  }
  record(b, { kind: "withdraw", actor: piece(actor) });
  b.units = b.units.filter(u => u !== actor);
  const winner = other(actor.side);
  if (actor.role === "king" && atSea(b.front, actor.side, b.settings)) {
    b.result = { winner, reason: "sea", final: true };
    return;
  }
  b.reserve.push(actor);
  if (actor.role !== "king") return;

  b.result = { winner, reason: "withdrawal", final: false };
  const { gain, banked, lost } = shiftFront(b, winner);
  record(b, { kind: "shift", gain, banked: banked.map(piece), lost: lost.map(piece) }, { casualties: lost });
  for (const survivor of b.units) checkPromotion(b, survivor);
}

function heal(u: Unit, amount: (channel: typeof channels[number]) => number) {
  for (const i of channels) {
    if (u.hp[i] >= u.max[i]) continue;
    u.max[i] = Math.max(0, u.max[i] - 1);
    u.hp[i] = Math.min(u.max[i], u.hp[i] + Math.round(amount(i)));
  }
}

// A new or revived unit occupies its square immediately and enters the
// regular initiative queue on the next turn.
function spawn(battle: Battle, side: Side, role: Role, cell: Cell, source: "raised" | "converted" | "revived", coin?: true): Unit {
  const unit = createUnit(side, role, role === "king" ? 0 : nextSlot(battle, side), battle.round, !!coin);
  unit.id += "-" + battle.turn + "-" + battle.events.length;
  unit.source = source;
  unit.x = cell.x;
  unit.y = cell.y;
  battle.units.push(unit);
  return unit;
}

function strike(battle: Battle, actor: Unit, victim: Piece) {
  const power = stats.profiles[actor.role].damage;
  const target = battle.units.find(u => u.id === victim.id)!;
  if (!power) throw new Error(`Missing damage values for ${actor.role}`);
  return damageUnit(battle, target, power);
}

// Boulders outlive their launchers. Check the occupants at impact and let
// each shot leave casualties before resolving another overlapping shot.
export function landBoulder(battle: Battle, center: Cell) {
  const hits = battle.units.flatMap(target => {
    const amount = boulderDamage(center, target);
    return amount ? [damageUnit(battle, target, [0, amount, 0, 0])] : [];
  });
  record(battle, { kind: "impact", center, offField: !inside(center, battle.settings), hits: hits.map(publicHit) },
    { casualties: hits.map(hit => hit.target) });
}

function damageUnit(battle: Battle, target: Unit, power: Readonly<Pools>) {
  for (const i of channels) {
    let damageTaken = power[i];
    if (target.armour && (i === 0 || i === 1)) {
      const absorbed = Math.min(target.armour[i], damageTaken);
      target.armour[i] -= absorbed;
      damageTaken -= absorbed;
    }
    target.hp[i] -= damageTaken;
  }
  // Both physical channels protect against this hit. Breaking either one
  // discards the whole suit before the next hit, even in the same activation.
  if (target.armour?.some(points => points <= 0)) delete target.armour;
  const lethal = target.hp.some(value => value <= 0);
  if (lethal) battle.units = battle.units.filter(u => u !== target);
  return { target, lethal };
}

function publicHit({ target, lethal }: ReturnType<typeof strike>) {
  return { target: piece(target), lethal };
}

// Apply one choice immediately. Snapshot only public facts for playback before
// any later activation can move or remove the pieces involved.
export function applyDecision(battle: Battle, unit: Unit, decision: Decision, activate: (target: Unit) => void) {
  const actor = piece(unit);
  const { kind, regenerate } = decision;
  if (regenerate) heal(unit, () => regenerate);
  switch (kind) {
    case "skip":
      // An inactive piece has no playback event or time cost.
      return;
    case "launch":
      record(battle, { kind, actor, center: decision.center });
      return;
    case "reload":
      record(battle, { kind, actor });
      return;
    case "withdraw":
      withdraw(battle, unit);
      return;
    case "hold":
      record(battle, { kind, actor });
      return;

    case "possess": {
      const host = battle.units.find(u => u.id === decision.target.id)!;
      record(battle, { kind, actor, target: piece(host) });
      battle.units = battle.units.filter(u => u !== unit);
      host.possession = { ghost: unit };
      host.side = unit.side;
      // Resolve the entire borrowed action, including follow-ups and spells,
      // before restoring allegiance. The host's ordinary slot stays untouched.
      activate(host);
      if (!battle.result && host.possession && battle.units.includes(host)) eject(battle, host);
      return;
    }

    case "swap": {
      // Keep both units in their original slots. The ally still acts later.
      const ally = battle.units.find(u => u.id === decision.ally.id)!;
      record(battle, { kind, actor, ally: piece(ally) });
      unit.x = ally.x;
      unit.y = ally.y;
      ally.x = actor.x;
      ally.y = actor.y;
      checkPromotion(battle, ally);
      return;
    }

    case "move": {
      const { x, y } = decision.to;
      record(battle, { kind, actor, to: { x, y } });
      unit.x = x;
      unit.y = y;
      checkPromotion(battle, unit);
      return;
    }

    case "raise": {
      const target = spawn(battle, unit.side, "skeleton", decision.body, "raised");
      record(battle, { kind, actor, target: piece(target) });
      return;
    }

    case "revive": {
      const { body, role, costFraction } = decision;
      const target = spawn(battle, unit.side, role, body, "revived", body.coin);
      target.hp.fill(stats.priest.revivedHP);
      for (const i of channels) unit.hp[i] = Math.floor(unit.hp[i] * (1 - costFraction));
      record(battle, { kind, actor, target: piece(target) }, { revivedBody: body });
      return;
    }

    case "devour": {
      // One whole body refills the ghoul to a fixed ceiling, never compounding.
      unit.hp.fill(stats.FED_GHOUL_HP);
      unit.max.fill(stats.FED_GHOUL_HP);
      const { x, y } = decision.body;
      record(battle, { kind, actor, target: { x, y } });
      return;
    }

    case "loot": {
      const { x, y } = decision.body;
      if (!battle.fallen.some(body => body.coin && same(body, decision.body))) return;
      battle.coins[unit.side]++;
      record(battle, { kind, actor, body: { x, y } });
      return;
    }

    case "steal": {
      if (battle.coins[decision.king.side] <= 0) return;
      battle.coins[decision.king.side]--;
      battle.coins[unit.side]++;
      record(battle, { kind, actor, king: piece(decision.king) });
      return;
    }

    case "blast":
    case "sweep": {
      // Resolve every target, even if one is a king, as a single atomic strike.
      const hits = decision.targets.map(target => strike(battle, unit, target));
      const impacts = { actor, hits: hits.map(publicHit) };
      record(battle, decision.kind === "blast"
        ? { kind: "blast", end: decision.end, ...impacts }
        : { kind: "sweep", ...impacts }, { casualties: hits.map(hit => hit.target) });
      return;
    }

    case "lightning": {
      // The entire chain was chosen before damage. A fallen link still conducts.
      const hits = decision.arcs.map(({ from: { x, y }, target }) =>
        ({ from: { x, y }, ...strike(battle, unit, target) }));
      record(battle, { kind, actor, hits: hits.map(({ from, ...hit }) => ({ from, ...publicHit(hit) })) },
        { casualties: hits.map(hit => hit.target) });
      return;
    }

    case "hit": {
      const hit = strike(battle, unit, decision.target);
      if (hit.lethal && decision.convertOnKill) {
        const zombie = spawn(battle, unit.side, "zombie", hit.target, "converted", hit.target.coin);
        record(battle, { kind: "convert", actor, target: piece(hit.target), zombie: piece(zombie) });
      } else {
        const { target, lethal } = hit;
        const back = { x: 2 * target.x - unit.x, y: 2 * target.y - unit.y };
        const pushedTo = decision.shoveOnHit && !lethal && inside(back, battle.settings) &&
          !at(battle.units, back) && !at(battle.pillars, back) ? back : undefined;
        const impact = publicHit(hit);
        if (pushedTo) Object.assign(target, pushedTo);
        record(battle, { kind, actor, ...impact, ...(pushedTo && { pushedTo }) }, { casualties: [target] });
        if (pushedTo) checkPromotion(battle, target);
      }
      return;
    }

    case "equip": {
      const ally = battle.units.find(u => u.id === decision.target.id)!;
      ally.armour ??= [decision.armour, decision.armour];
      record(battle, { kind, actor, target: piece(ally) });
      // A single strike uses normal damage and death handling. It consumes
      // neither the fighter's own activation nor its private role state.
      if (decision.strike) applyDecision(battle, ally, decision.strike, activate);
      return;
    }

    case "polymorph": {
      const ally = battle.units.find(u => u.id === decision.ally.id)!;
      const enemy = battle.units.find(u => u.id === decision.enemy.id)!;
      record(battle, { kind, actor, ally: piece(ally), enemy: piece(enemy) });
      const { role, armour } = ally;
      changeForm(ally, enemy.role, enemy.armour);
      changeForm(enemy, role, armour);
      for (const changed of [ally, enemy]) {
        if (changed.asleep && !traits.sleepable(changed.role)) wake(battle, changed, "polymorph");
        if (changed.possession && !traits.possessable(changed.role)) eject(battle, changed);
        checkPromotion(battle, changed);
      }
      return;
    }

    case "sleep": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      target.asleep = true;
      record(battle, { kind, actor, target: piece(target) });
      return;
    }

    case "cast": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      record(battle, { kind, actor, target: piece(target), lethal: false });
      // Resolve immediately. In particular, a possessed Sorcerer grants its
      // bonus while the Ghost is still inside and cannot be targeted again.
      activate(target);
      return;
    }
    case "heal": {
      const target = battle.units.find(u => u.id === decision.target.id)!;
      const before: Pools = [...target.hp];
      heal(target, i => stats.healing[i] * decision.strength);
      if (decision.cost) {
        // Fatigue can close a one-point wound without restoring any HP.
        for (const i of channels) {
          if (target.hp[i] > before[i]) unit.hp[i] -= decision.cost;
        }
      }
      record(battle, { kind, actor, target: piece(target), lethal: false });
      return;
    }
  }
  throw new Error(`Unhandled decision ${kind satisfies never}`);
}
