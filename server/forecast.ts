import type { Event, Piece, Side } from "../shared/board.js";
import { createUnit } from "../shared/deployment.js";
import type { Battle, Unit } from "../shared/game.js";
import { boulderDamage } from "../shared/rules.js";
import * as stats from "../shared/stats.js";

// Forecast enemy health from the public turn reports. Start survivors at
// full strength when earlier wounds aren't in this battle's history. This
// deliberately misses some details such as group healing and regeneration.
function observe(enemies: Map<string, Unit>, event: Event) {
  function hit(target: Piece, power: readonly number[]) {
    const u = enemies.get(target.id);
    if (!u) return;
    for (const i of [0, 1, 2, 3] as const) {
      let damage = power[i]!;
      if (u.armour && (i === 0 || i === 1)) {
        const absorbed = Math.min(damage, u.armour[i]);
        u.armour[i] -= absorbed;
        damage -= absorbed;
      }
      // A piece still on the board must have survived the hit.
      u.hp[i] = Math.max(1, u.hp[i] - damage);
    }
    if (u.armour?.some(n => !n)) delete u.armour;
  }

  if (event.kind === "impact") {
    for (const { target } of event.hits) hit(target, [0, boulderDamage(event.center, target), 0, 0]);
  } else if (event.kind === "hit" || "hits" in event) {
    const power = stats.profiles[event.actor.role].damage!;
    if (event.kind === "hit") hit(event.target, power);
    else for (const { target } of event.hits) hit(target, power);
  } else if (event.kind === "heal" || event.kind === "revive" || event.kind === "equip") {
    const u = enemies.get(event.target.id);
    if (!u) return;
    if (event.kind === "equip") u.armour ??= [stats.SQUIRE_ARMOUR, stats.SQUIRE_ARMOUR];
    if (event.kind === "revive") u.hp.fill(stats.priest.revivedHP);
    if (event.kind === "heal") {
      const strength = event.actor.role === "shaman" ? stats.shaman.strength : 1;
      stats.healing.forEach((n, i) => { u.hp[i] = Math.min(u.max[i]!, u.hp[i]! + n * strength); });
    }
  } else if ("actor" in event) {
    const u = enemies.get(event.actor.id);
    if (!u) return;
    if (event.kind === "transform") u.hp = [...u.max];
    if (event.kind === "devour") {
      u.max.fill(stats.FED_GHOUL_HP);
      u.hp.fill(stats.FED_GHOUL_HP);
    }
    if (event.kind === "reload") {
      const remaining = u.roleState?.reload ?? stats.catapult.reload;
      u.roleState = { reload: Math.max(0, remaining - 1) };
    }
    if (event.kind === "launch") delete u.roleState;
  }
}

// Use our own army and the visible enemy roster. Never copy enemy HP, worn
// armour, private state or the identities and remaining coins under the bones.
export function forecast(battle: Readonly<Battle>, side: Side, history: readonly Event[][]): Battle {
  const enemies = new Map<string, Unit>();
  const units = battle.units.map(u => {
    if (u.side === side) return u;
    const { id, role, slot, x, y, source, asleep } = u;
    const estimate = { ...createUnit(u.side, role, slot, battle.round), id, x, y, source, asleep };
    enemies.set(id, estimate);
    return estimate;
  });
  for (const events of history) {
    for (const event of events) observe(enemies, event);
  }
  return { ...battle, units, events: [], fallen: battle.fallen.map(({ x, y }) => ({ x, y })),
    reserve: battle.reserve.map(u => u.side === side ? u : createUnit(u.side, u.role, u.slot, battle.round)) };
}
