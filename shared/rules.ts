import { at, home, inside, king, other, steps } from "./board.js";
import { traits } from "./traits.js";
import type { Cadaver, Cell, LightningArc, Order, Piece, Role, Side } from "./board.js";
import { fieldCells, type FieldSize, type WarSettings } from "./settings.js";
import type { Pools } from "./protocol.js";
import * as stats from "./stats.js";
import { distanceSquared, nearest, retreat, walk, walkToEdge } from "./tactics.js";
import type { Movement } from "./tactics.js";

export { FED_GHOUL_HP } from "./stats.js";

// A rule reads the live field and returns its action and any change to its
// own private state. Only the resolver changes the battle and records events.
export type RoleState = Readonly<{
  guardResting?: boolean;
  automatonResting?: boolean;
  shamanRetreating?: boolean;
  reload?: number;
}>;
type Actor = Readonly<Piece & {
  slot: number;
  hp: Readonly<Pools>;
  max: Readonly<Pools>;
  armour?: readonly [number, number];
  sleepResistant?: true;
  roleState?: RoleState;
  possession?: { readonly ghost: Piece };
}>;
type Field = {
  readonly settings: WarSettings;
  readonly front: number;
  readonly units: readonly Actor[];
  readonly coins: Readonly<Record<Side, number>>;
  readonly fallen: readonly Readonly<Cadaver>[];
  readonly pillars: readonly Readonly<Cell>[];
};
type Strike =
  | { kind: "hit"; target: Piece; convertOnKill?: boolean; shoveOnHit?: boolean }
  | { kind: "blast"; end: Cell; targets: Piece[] };
export type Decision = (Movement
  | { kind: "swap"; ally: Piece }
  | { kind: "skip" }
  | Strike
  | { kind: "heal"; target: Piece; strength: number; cost?: number }
  | { kind: "equip"; target: Piece; armour: number; strike?: Strike }
  | { kind: "cast"; target: Piece }
  | { kind: "sleep"; target: Piece }
  | { kind: "possess"; target: Piece }
  | { kind: "polymorph"; ally: Piece; enemy: Piece }
  | { kind: "raise" | "devour"; body: Cell }
  | { kind: "revive"; body: Cadaver; role: Role; costFraction: number }
  | { kind: "loot"; body: Cell }
  | { kind: "steal"; king: Piece }
  | { kind: "sweep"; targets: Piece[] }
  | { kind: "launch"; center: Cell }
  | { kind: "reload" }
  | { kind: "lightning"; arcs: LightningArc[] }
) & {
  // Replace the actor's private state for its next activation, even within this turn.
  nextState?: RoleState;
  regenerate?: number;
  // Follow-ups read the updated field before the next piece acts.
  nextStep?: (actor: Actor, field: Field) => Decision;
};

// Kings have already committed to a square. Its occupant may have changed.
export function followOrder(actor: Piece, order: Order, units: readonly Piece[]): Decision {
  if (order === "withdraw") return { kind: "withdraw" };
  const target = at(units, order);
  if (!target) return { kind: "move", to: order };
  if (target.side !== actor.side) return { kind: "hit", target };
  if (target.id === actor.id) return { kind: "hold" };
  return { kind: "swap", ally: target };
}

// Every autonomous role needs an explicit rule, including summons that cannot be bought.
type Rule = (actor: Actor, field: Field) => Decision;
export const rules: Record<Exclude<Role, "king">, Rule> = {
  knight(actor, field) {
    if (lowHealth(actor) && lastOfKind(actor, field)) return retreat(actor, field);
    return melee(actor, field);
  },

  mercenary(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    return melee(actor, field);
  },

  monk(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side));
    if (!enemy) return { kind: "hold" };
    return steps(actor, enemy) === 1 ? { kind: "hit", target: enemy } : walk(actor, enemy, field);
  },

  guard(actor, field) {
    // Heavy armour delays a second step, never a strike or a rear-edge exit.
    const intent = lowHealth(actor) ? retreat(actor, field) : melee(actor, field);
    const mustRest = actor.roleState?.guardResting && intent.kind === "move";
    const action: Decision = mustRest ? { kind: "hold" } : intent;
    return { ...action, nextState: { guardResting: action.kind === "move" } };
  },

  automaton(actor, field) {
    const action = melee(actor, field);
    if (action.kind === "move" && actor.roleState?.automatonResting) {
      return { kind: "hold", nextState: { automatonResting: false } };
    }
    return { ...action, nextState: { automatonResting: action.kind === "move" } };
  },

  ogre(actor, field) {
    return melee(actor, field);
  },

  pikemen(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    return melee(actor, field, directReach(actor));
  },

  amazon(actor, field) {
    const enemies = field.units.filter(u => u.side !== actor.side);
    const fleeing = lowHealth(actor);
    if (fleeing && enemies.some(enemy => steps(actor, enemy) <= directReach(enemy))) return retreat(actor, field);

    const reach = directReach(actor);
    const target = enemies.filter(u => steps(actor, u) <= reach).sort((a, b) =>
      weakestHealthFraction(a) - weakestHealthFraction(b) ||
      distanceSquared(actor, a) - distanceSquared(actor, b) || a.slot - b.slot)[0];
    if (target) return { kind: "hit", target };
    if (fleeing) return retreat(actor, field);

    const closest = nearest(actor, enemies);
    return closest ? walk(actor, closest, field) : { kind: "hold" };
  },

  archer(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    return bow(actor, field);
  },

  elf(actor, field) {
    if (lowHealth(actor) && lastOfKind(actor, field)) return retreat(actor, field);
    return bow(actor, field);
  },

  wolf(actor, field) {
    const prey = nearestPrey(actor, field);
    if (!prey) return { kind: "hold" };
    if (steps(actor, prey) === 1) return contactStrike(actor, prey, field);
    const first = walk(actor, prey, field);
    if (first.kind !== "move") return first;
    // The second step can change direction or stop at contact, never bite.
    return { ...first, nextStep(wolf, current) {
      const enemy = nearestPrey(wolf, current);
      if (!enemy || steps(wolf, enemy) <= 1) return { kind: "hold" };
      return walk(wolf, enemy, current);
    } };
  },

  beast(actor, field) {
    if (actor.hp.some(hp => hp < stats.retreatHP.beast)) return fastRetreat(actor, field);
    return pounce(actor, field, stats.BEAST_POUNCE_STEPS);
  },

  samurai(actor, field) {
    const enemy = nearestEnemy(actor, field.units);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > 1) return walk(actor, enemy, field);

    // One sweep, then try to advance towards the original nearest enemy.
    const targets = field.units.filter(u => u.side !== actor.side && steps(actor, u) === 1);
    return {
      kind: "sweep", targets,
      nextStep: (samurai, current) => walk(samurai, enemy, current),
    };
  },

  barbarian(actor, field) {
    // March like a retreating unit towards the other side. Even a sidestep beats a fight.
    const step = walkToEdge(actor, other(actor.side), field);
    if (step.kind === "move") return step;

    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side && steps(actor, u) === 1));
    return enemy ? contactStrike(actor, enemy, field) : { kind: "hold" };
  },

  berserker(actor, field) {
    const enemy = nearestEnemy(actor, field.units);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > 1) return walk(actor, enemy, field);

    // A kill can expose a second target. Step towards the last foe struck.
    return { ...contactStrike(actor, enemy, field), nextStep(fighter, current) {
      const second = nearestEnemy(fighter, current.units);
      if (!second || steps(fighter, second) > 1) return walk(fighter, enemy, current);
      return {
        ...contactStrike(fighter, second, current),
        nextStep: (unit, updated) => walk(unit, second, updated),
      };
    } };
  },

  healer(actor, field) {
    if (lowHealth(actor, stats.retreatHP.healer)) return retreat(actor, field);
    const helpers = field.units.filter(u =>
      u.side === actor.side && u.role === "healer" && !u.asleep && steps(actor, u) === 1);
    return tendWounds(actor, field, 1 + helpers.length * stats.HEALER_BONUS);
  },

  shaman(actor, field) {
    // A small recovery should not immediately send a fleeing shaman back.
    const threshold = actor.roleState?.shamanRetreating ? stats.shaman.resumeAt : stats.shaman.retreatBelow;
    const shamanRetreating = actor.hp.some(hp => hp < threshold);
    const action = shamanRetreating ? retreat(actor, field)
      : tendWounds(actor, field, stats.shaman.strength, stats.shaman.cost);
    return { ...action, regenerate: stats.shaman.regenerate, nextState: { shamanRetreating } };
  },

  squire(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const ally = nearest(actor, field.units.filter(u => u.side === actor.side && traits.equippable(u.role)));
    if (!ally) return retreat(actor, field);
    if (steps(actor, ally) > 1) return walk(actor, ally, field);

    // Replace broken armour, but never top up a surviving suit. Either way,
    // the Squire can prompt one contact strike on each visit.
    const enemy = nearestEnemy(ally, field.units);
    const strike = !ally.asleep && enemy && steps(ally, enemy) === 1 ? contactStrike(ally, enemy, field) : undefined;
    if (ally.armour && !strike) return { kind: "hold" };
    return { kind: "equip", target: ally, armour: stats.SQUIRE_ARMOUR, strike };
  },

  flagbearer(actor, field) {
    if (wounded(actor)) return retreat(actor, field);
    const enemy = nearest(actor, field.units.filter(u => u.side !== actor.side));
    if (!enemy || steps(actor, enemy) === 1) return { kind: "hold" };
    return walk(actor, enemy, field);
  },

  sorcerer(actor, field) {
    if (lowHealth(actor, stats.retreatHP.sorcerer)) return retreat(actor, field);
    const target = nearest(actor, field.units.filter(u =>
      u.side === actor.side && traits.accelerable(u.role)));
    if (!target) return retreat(actor, field);
    if (steps(actor, target) <= stats.SORCERER_RANGE) return { kind: "cast", target };
    return walk(actor, target, field);
  },

  wizard(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const reach = directReach(actor);
    const enemy = nearestEnemy(actor, field.units, reach);
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) > reach) return walk(actor, enemy, field);
    return { kind: "lightning", arcs: lightningArcs(actor, enemy, field.units) };
  },

  catapult(actor, field) {
    // Check at the moment of activation. Losing the crew pauses the winch
    // without erasing reload progress or affecting a shot already in flight.
    const crew = field.units.some(u =>
      u.side === actor.side && !u.asleep && steps(actor, u) === 1 && traits.canCrewCatapult(u.role));
    if (!crew) return { kind: "skip" };
    // Recruits and returning reserves have no progress. A survivor keeps
    // its remaining load time, including zero when ready to fire.
    const reload = actor.roleState?.reload ?? stats.catapult.reload;
    if (reload > 0) return { kind: "reload", nextState: { reload: reload - 1 } };
    const center = aimCatapult(actor, field);
    if (!center) return { kind: "hold" };
    return { kind: "launch", center, nextState: { reload: stats.catapult.reload } };
  },

  efreet(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    return melee(actor, field);
  },

  witch(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);
    const eligible = field.units.filter(u => u.id !== actor.id && traits.polymorphable(u.role));
    const allies = eligible.filter(u => u.side === actor.side);
    const enemies = eligible.filter(u => u.side !== actor.side);

    // Follow an ally already touching a valid enemy before escorting an idle one.
    const engaged = allies.filter(ally => enemies.some(enemy => steps(ally, enemy) === 1));
    const ally = nearest(actor, engaged.length ? engaged : allies);
    if (!ally) return retreat(actor, field);
    if (steps(actor, ally) > 1) return walk(actor, ally, field);

    // The ally is the link. The Witch need not touch the enemy herself.
    const enemy = nearest(ally, enemies.filter(u => steps(ally, u) === 1));
    return enemy ? { kind: "polymorph", ally, enemy } : { kind: "hold" };
  },

  fairy(actor, field) {
    const targets = field.units.filter(u => u.side !== actor.side && traits.sleepable(u.role));
    if (!targets.length || lowHealth(actor)) return fastRetreat(actor, field);
    const enemy = nearest(actor, targets.filter(u => !u.sleepResistant));
    // Hover when every potential listener is still alert to the song.
    if (!enemy) return { kind: "hold" };
    if (steps(actor, enemy) === 1) return { kind: "sleep", target: enemy };
    return walk(actor, enemy, field);
  },

  ghost(actor, field) {
    // Possession grants one immediate action for our side. The Ghost emerges
    // as soon as it finishes, leaving the host's normal turn intact.
    const target = nearest(actor, field.units.filter(u =>
      u.side !== actor.side && !u.possession && traits.possessable(u.role)));
    if (!target) return { kind: "hold" };
    if (steps(actor, target) === 1) return { kind: "possess", target };
    // Drift through stone, but spend the whole activation on the step.
    return walk(actor, target, { ...field, pillars: [] });
  },

  zombie(actor, field) {
    return melee(actor, field);
  },

  ghoul(actor, field) {
    if (actor.hp.some(hp => hp < stats.FED_GHOUL_HP)) {
      const body = bodiesByDistance(actor, field)[0];
      if (body) {
        if (steps(actor, body) <= 1) return { kind: "devour", body };
        // Fight an immediate threat rather than turning away for a distant meal.
        const enemy = nearestEnemy(actor, field.units);
        if (enemy && steps(actor, enemy) === 1) return { kind: "hit", target: enemy };
        return walk(actor, body, field);
      }
    }
    return melee(actor, field);
  },

  necromancer(actor, field) {
    const body = bodiesByDistance(actor, field)[0];
    if (body) {
      if (steps(actor, body) <= stats.NECROMANCER_RANGE) return { kind: "raise", body };
      return walk(actor, body, field);
    }
    const escort = nearestEscort(actor, field.units);
    return escort ? walk(actor, escort, field) : retreat(actor, field);
  },

  priest(actor, field) {
    if (lowHealth(actor, stats.retreatHP.priest)) return retreat(actor, field);
    const bodies = bodiesByDistance(actor, field, c => c.identity?.side === actor.side &&
      traits.revivable(c.identity.role));
    // The King takes priority only if the Priest can revive him right now.
    const body = bodies.find(c => c.identity?.role === "king" && steps(actor, c) === 1) ?? bodies[0];
    if (body?.identity) {
      if (steps(actor, body) === 1) {
        return { kind: "revive", body, role: body.identity.role, costFraction: stats.priest.costFraction };
      }
      return walk(actor, body, field);
    }

    // Stay beside the closest ally whose race can leave a revivable body.
    const ally = nearest(actor, field.units.filter(u =>
      u.side === actor.side && traits.revivable(u.role)));
    if (!ally || steps(actor, ally) === 1) return { kind: "hold" };
    return walk(actor, ally, field);
  },

  leprechaun(actor, field) {
    if (lowHealth(actor)) return retreat(actor, field);

    const rival = other(actor.side);
    // A possessed King fighting for us is no longer a hostile target.
    const crown = field.coins[rival] > 0 ? king(field.units, rival) : undefined;
    const monarch = crown?.side === rival ? crown : undefined;
    const body = field.fallen.filter(c => c.coin && inside(c, field.settings))
      .sort((a, b) => distanceSquared(actor, a) - distanceSquared(actor, b))[0];
    if (body && (!monarch || distanceSquared(actor, body) <= distanceSquared(actor, monarch))) {
      return steps(actor, body) <= 1 ? { kind: "loot", body } : walk(actor, body, field);
    }
    if (monarch) return steps(actor, monarch) === 1 ? { kind: "steal", king: monarch } : walk(actor, monarch, field);
    return { kind: "hold" };
  },

  skeleton(actor, field) {
    return melee(actor, field);
  },
};

/**
 * An empty square can cover more enemies than any occupied one. On equal
 * counts prefer a direct hit, then the closer square, then board order.
 * Save only the square so later movement can change who gets hit.
 */
function aimCatapult(actor: Actor, field: Field): Cell | undefined {
  const enemies = field.units.filter(u => u.side !== actor.side);
  if (!enemies.length) return;
  let best: Cell | undefined;
  let bestScore = 0;
  for (const cell of fieldCells(field.settings)) {
    // Two points per enemy in the area, one extra for a direct hit.
    let score = 0;
    for (const enemy of enemies) {
      const range = steps(cell, enemy);
      if (range <= 1) score += range === 0 ? 3 : 2;
    }
    if (!best || score > bestScore ||
        (score === bestScore && distanceSquared(actor, cell) < distanceSquared(actor, best))) {
      best = cell;
      bestScore = score;
    }
  }
  return best;
}

/** Contusion is the only damage channel affected by falling stone. */
export function boulderDamage(center: Cell, cell: Cell): number {
  const range = steps(center, cell);
  return range === 0 ? stats.catapult.direct : range === 1 ? stats.catapult.splash : 0;
}

/** Take up to two steps home. The second can carry the piece into reserve. */
function fastRetreat(actor: Actor, field: Field): Decision {
  const first = retreat(actor, field);
  return first.kind === "move" ? { ...first, nextStep: retreat } : first;
}

/** Wolves and Beasts follow scent. A Flagbearer is ordinary prey. */
function nearestPrey(actor: Actor, field: Field) {
  return nearest(actor, field.units.filter(u => u.side !== actor.side));
}

/**
 * Recheck the nearest enemy after each step, including the last one.
 * Contact ends the chase with a single strike, even if a step remains.
 */
function pounce(actor: Actor, field: Field, stepsLeft: number): Decision {
  const enemy = nearestPrey(actor, field);
  if (!enemy) return { kind: "hold" };
  if (steps(actor, enemy) === 1) return contactStrike(actor, enemy, field);
  if (!stepsLeft) return { kind: "hold" };
  const step = walk(actor, enemy, field);
  if (step.kind !== "move") return step;
  return { ...step, nextStep: (beast, current) => pounce(beast, current, stepsLeft - 1) };
}

function conducts(unit: Actor) {
  return traits.conductive(unit.role) || unit.armour !== undefined;
}

/**
 * From a conductor, trace all eight neighbours before resolving the cast
 * regardless of side. Each arc also queues its target for the next wave.
 * Remove it on discovery so forks can meet without striking anyone twice.
 */
function lightningArcs(wizard: Piece, enemy: Actor, units: readonly Actor[]): LightningArc[] {
  const arcs: LightningArc[] = [{ from: wizard, target: enemy }];
  if (!conducts(enemy)) return arcs;

  // Read in board order so the same formation always draws the same branches.
  const remaining = new Set(units.filter(u => u.id !== enemy.id && conducts(u))
    .sort((a, b) => a.y - b.y || a.x - b.x));
  for (const { target: from } of arcs) {
    for (const target of remaining) {
      if (steps(from, target) !== 1) continue;
      remaining.delete(target);
      arcs.push({ from, target });
    }
  }
  return arcs;
}

/** A march or a shift of the front can bring a surviving Barbarian to the far edge. */
export function promotion(actor: Piece, settings: FieldSize) {
  if (actor.role === "barbarian" && actor.x === home(other(actor.side), settings)) return "berserker";
}

/**
 * Keep effects inherent to a single strike here so a Squire's warning
 * triggers them too. A Samurai's sweep belongs to its full activation.
 */
function contactStrike(actor: Actor, target: Actor, field: Field): Strike {
  if (actor.role === "efreet") {
    // The flaming sword always reaches one square past the enemy, friend or foe.
    const behind = { x: 2 * target.x - actor.x, y: 2 * target.y - actor.y };
    const end = inside(behind, field.settings) ? behind : { x: target.x, y: target.y };
    const second = at(field.units, behind);
    return { kind: "blast", end, targets: second ? [target, second] : [target] };
  }
  const convertOnKill = actor.role === "zombie" && traits.convertible(target.role);
  const shove = actor.role === "ogre" && traits.shoveable(target.role);
  return { kind: "hit", target, convertOnKill, ...(shove && { shoveOnHit: true }) };
}

/**
 * List exposed bodies from nearest to farthest, oldest first on a tie.
 * A Ghoul can also eat a body under its own feet. A Necromancer needs a free
 * square for the Skeleton. Each role checks its own range after choosing.
 */
function bodiesByDistance(actor: Actor, field: Field, eligible: (body: Cadaver) => boolean = () => true) {
  return field.fallen.filter(c => {
    if (!eligible(c) || !inside(c, field.settings) || at(field.pillars, c)) return false;
    const occupant = at(field.units, c);
    return !occupant || (actor.role === "ghoul" && occupant.id === actor.id);
  }).sort((a, b) => distanceSquared(actor, a) - distanceSquared(actor, b));
}

/**
 * A Knight or Elf retreats at low health only when no other ally of the
 * same role remains on the field. Allies in reserve do not count.
 */
function lastOfKind(actor: Actor, field: Field) {
  return field.units.filter(u => u.side === actor.side && u.role === actor.role).length === 1;
}

/**
 * Any channel below its current maximum makes a piece eligible for healing
 * and prompts a Flagbearer to retreat. Healing fatigue can lower that maximum.
 */
export const wounded = (actor: Actor) => actor.hp.some((hp, i) => hp < actor.max[i]!);

/**
 * Use the same range for an attack and a wounded Amazon's safety check.
 * She avoids all adjacent enemies, even support pieces, and checks ranged
 * threats from their current squares without predicting their next action.
 */
function directReach(unit: Piece) {
  return stats.profiles[unit.role].reach ?? 1;
}

/** One depleted pool can kill a unit, so the Huntress looks for the worst wound. */
function weakestHealthFraction(actor: Actor) {
  return actor.hp.reduce((lowest, hp, i) => Math.min(lowest, hp / actor.max[i]!), 1);
}

/**
 * Check each channel against its fixed retreat threshold (L, C, F, E).
 * One low channel is enough, even if healing fatigue has lowered its maximum.
 */
const lowHealth = (actor: Actor, threshold: Readonly<Pools> = stats.retreatHP.standard) =>
  actor.hp.some((hp, i) => hp < threshold[i]!);

export const canFight = (unit: Piece) => traits.combatant(unit.role);

/**
 * Give an idle Healer, Shaman or Necromancer a friendly combatant to
 * follow. If no one remains to escort, the caller heads home.
 */
function nearestEscort(actor: Actor, units: readonly Actor[]) {
  return nearest(actor, units.filter(u => u.side === actor.side && canFight(u)));
}

/**
 * Both seek the nearest wounded ally of a different role. Only Healers
 * give a wounded King at contact priority over a closer patient.
 * Without a patient they escort an ally. Strength multiplies the base heal.
 * Shamans pay only from channels where the patient actually gains HP.
 */
function tendWounds(actor: Actor, field: Field, strength: number, cost = 0): Decision {
  const patients = field.units.filter(u =>
    u.side === actor.side && u.role !== actor.role && traits.healable(u.role) && wounded(u));
  const adjacentKing = actor.role === "healer"
    ? patients.find(u => u.role === "king" && steps(actor, u) === 1)
    : undefined;
  const patient = adjacentKing ?? nearest(actor, patients);
  const target = patient ?? nearestEscort(actor, field.units.filter(u => traits.healable(u.role)));
  if (!target) return retreat(actor, field);
  if (steps(actor, target) > 1) return walk(actor, target, field);
  if (!patient) return { kind: "hold" };
  return { kind: "heal", target: patient, strength, cost };
}

/**
 * Fighters prefer the nearest awake Flagbearer within the banner's range.
 * If they can already reach their closest enemy, the banner must also be
 * within weapon reach. Kings and support pieces choose targets separately.
 */
function nearestEnemy(actor: Actor, units: readonly Actor[], reach = 1) {
  const enemies = units.filter(u => u.side !== actor.side);
  const closest = nearest(actor, enemies);
  // A banner never changes the machine's target, even on a Squire's warning.
  if (actor.role === "automaton") return closest;
  const radius = closest && steps(actor, closest) <= reach
    ? Math.min(reach, stats.FLAGBEARER_RANGE) : stats.FLAGBEARER_RANGE;
  return nearest(actor, enemies.filter(u => u.role === "flagbearer" && !u.asleep && steps(actor, u) <= radius)) ?? closest;
}

/**
 * Strike if the target starts in reach, otherwise try one step toward it.
 * Pikemen can strike from two squares away. A step never includes a hit.
 */
function melee(actor: Actor, field: Field, reach = 1): Decision {
  const enemy = nearestEnemy(actor, field.units, reach);
  if (!enemy) return { kind: "hold" };
  if (steps(actor, enemy) <= reach) return contactStrike(actor, enemy, field);
  return walk(actor, enemy, field);
}

/**
 * Archers and Elves shoot at two or three steps and close from farther away.
 * At contact they try to back away and hold if every escape route is blocked.
 */
function bow(actor: Actor, field: Field): Decision {
  const range = directReach(actor);
  const enemy = nearestEnemy(actor, field.units, range);
  if (!enemy) return { kind: "hold" };
  const distance = steps(actor, enemy);
  if (distance === 1) return walk(actor, enemy, field, "away");
  if (distance <= range) return { kind: "hit", target: enemy };
  return walk(actor, enemy, field);
}
