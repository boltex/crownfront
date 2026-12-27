import { leavesBody, type Role } from "./board.js";

// These checks describe the current form. Each rule still checks allegiance,
// distance and individual conditions such as wounds or an existing possession.
const only = (...roles: Role[]) => (role: Role) => roles.includes(role);
const except = (...roles: Role[]) => (role: Role) => !roles.includes(role);

const combatant = only("king", "knight", "mercenary", "archer", "elf", "wolf", "beast", "samurai",
  "zombie", "skeleton", "ghoul", "guard", "pikemen", "barbarian", "berserker", "amazon", "monk",
  "automaton", "ogre", "wizard", "efreet", "catapult");
const cannotEquip = only("wolf", "beast", "wizard", "catapult");
const cannotRevive = only("priest", "zombie", "ghoul");

export const traits = {
  combatant,
  canCrewCatapult: except("wolf", "beast", "fairy", "ghost", "catapult"),
  equippable: (role: Role) => combatant(role) && !cannotEquip(role),
  healable: except("ghost", "automaton", "catapult"),
  sleepable: except("zombie", "skeleton", "ghost", "fairy", "automaton", "catapult"),
  possessable: except("ghost", "automaton", "catapult"),
  polymorphable: except("king", "ghost", "catapult"),
  accelerable: except("king", "sorcerer", "catapult"),
  convertible: except("king", "zombie", "skeleton", "ghoul", "ghost", "fairy", "automaton", "catapult"),
  revivable: (role: Role) => leavesBody({ role }) && !cannotRevive(role),
  conductive: only("knight", "mercenary", "guard", "samurai", "pikemen", "automaton"),
  shoveable: except("ghost"),
  // Only initial placement and recruitment use this. A revival or conversion
  // inherits whatever coin is left, and polymorph never transfers a coin.
  startsWithCoin: except("wolf", "beast", "catapult", "fairy", "skeleton"),
};
