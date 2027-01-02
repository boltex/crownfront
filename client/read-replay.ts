import { ROLES, type Event } from "../shared/board.js";
import { MAX_REPLAY_BYTES, MAX_REPLAY_FILE_BYTES, REPLAY_VERSION, type Replay } from "../shared/replay.js";
import { isWarSettings, type WarSettings } from "../shared/settings.js";

// Treat files as untrusted data. Each record has an exact list of fields so
// private engine state or arbitrary properties cannot reach playback.
type Check = (value: unknown) => boolean;
type Fields = Record<string, Check>;
const record = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);
function shape(fields: Fields): Check {
  const keys = Object.keys(fields);
  return v => record(v) && Object.keys(v).every(k => Object.hasOwn(fields, k))
    && keys.every(k => fields[k]!(v[k]));
}
const optional = (test: Check): Check => v => v === undefined || test(v);
const list = (test: Check): Check => v => Array.isArray(v) && v.every(test);
const oneOf = (...values: unknown[]): Check => v => values.includes(v);
const int = (min: number, max = Number.MAX_SAFE_INTEGER): Check =>
  v => typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;
const text = (max: number): Check => v => typeof v === "string" && v.length > 0 && v.length <= max && !/[\x00-\x1f]/.test(v);
const date: Check = v => typeof v === "string" && v.length === 24 && Number.isFinite(Date.parse(v))
  && new Date(v).toISOString() === v;
const side = oneOf("gold", "red");
const yes = optional(oneOf(true));
const bool = oneOf(true, false);
const player = shape({ name: text(256), difficulty: optional(oneOf("easy", "hard", "custom")) });
const both = (check: Check) => shape({ gold: check, red: check });
const bothPurses = both(int(0));
const empty = shape({});

function schema(settings: WarSettings) {
  const { width, height, coast } = settings;
  const xy = { x: int(0, width - 1), y: int(0, height - 1) };
  const cell = shape(xy);
  // An in-flight boulder can travel offscreen during a front shift.
  const landing = shape({ x: int(-2 * coast, width - 1 + 2 * coast), y: xy.y });
  const identity: Fields = {
    id: v => typeof v === "string" && /^[a-zA-Z0-9-]{1,100}$/.test(v),
    side, role: oneOf(...ROLES), asleep: yes, possessed: yes,
  };
  const source = oneOf("survivor", "reserve", "recruit", "raised", "converted", "revived");
  const piece = shape({ ...xy, ...identity });
  const unit = shape({ ...xy, ...identity, source });
  const benched = shape({ x: oneOf(-1), y: oneOf(-1), ...identity, source });
  const board = shape({
    round: int(1), turn: int(1), inactiveTurns: int(0), front: int(-coast, coast), first: side,
    mobilization: both(shape({ columns: int(1, width), levy: int(0), deepestLoss: int(0, coast) })),
    coins: v => bothPurses(v) || empty(v),
    units: list(unit), reserve: list(v => unit(v) || benched(v)),
    pillars: list(cell), fallen: list(cell), boulders: list(landing),
  });

  const actor = { actor: piece };
  const target = { ...actor, target: piece };
  const hit = { target: piece, lethal: bool };
  const hits = list(shape(hit));
  const strike = { ...target, lethal: optional(bool) };
  const events: Record<Event["kind"], Fields> = {
    hold: actor, withdraw: actor, capture: actor, kingFall: actor, reload: actor,
    move: { ...actor, to: cell }, swap: { ...actor, ally: piece },
    wake: { ...actor, cause: optional(oneOf("polymorph", "hit")) },
    possess: target, sleep: target, eject: { ...actor, ghost: unit, banked: bool },
    polymorph: { ...actor, ally: piece, enemy: piece },
    hit: { ...strike, pushedTo: optional(cell) }, heal: strike, equip: strike, cast: strike,
    launch: { ...actor, center: cell }, impact: { center: landing, offField: bool, hits },
    loot: { ...actor, body: cell }, steal: { ...actor, king: piece },
    raise: target, revive: target, devour: { ...actor, target: cell },
    convert: { ...target, zombie: piece }, transform: { ...actor, role: oneOf("berserker") },
    sweep: { ...actor, hits }, blast: { ...actor, end: cell, hits },
    lightning: { ...actor, hits: list(shape({ ...hit, from: cell })) },
    shift: { gain: int(-width, width), banked: list(piece), lost: list(piece) },
  };
  const checks = new Map(Object.entries(events).map(([kind, fields]) => [kind, shape({ kind: oneOf(kind), ...fields })]));
  const event: Check = v => record(v) && typeof v.kind === "string" && !!checks.get(v.kind)?.(v);
  const withdrawal = shape({ board, result: shape({ winner: side, reason: oneOf("withdrawal"), final: oneOf(false) }) });
  const draw = shape({ winner: oneOf(null), reason: oneOf("draw", "stalemate"), final: oneOf(true) });
  const win = shape({ winner: side, reason: oneOf("regicide", "capture", "sea", "forfeit", "stalemate"), final: oneOf(true) });
  return shape({
    formatVersion: oneOf(REPLAY_VERSION), gameVersion: text(100), id: text(64),
    mode: oneOf("practice", "multiplayer"), name: text(40), players: both(player),
    startedAt: date, finishedAt: date, settings: isWarSettings,
    turns: list(shape({ start: board, events: list(event), withdrawal: optional(withdrawal) })),
    end: shape({ board, result: v => draw(v) || win(v), duringDeployment: yes }),
  });
}

// Check the recorded timeline without asking today's combat rules to
// reproduce old turns. Forfeits can interrupt either side of a redeployment.
function continuous({ turns, end, mode }: Replay) {
  const forfeit = end.result.reason === "forfeit";
  if (forfeit ? mode !== "multiplayer" : !turns.length || end.duringDeployment) return false;
  let round = 1, turn = 1, front = 0;
  for (const t of turns) {
    if (t.start.round !== round || t.start.turn !== turn || t.start.front !== front ||
        !bothPurses(t.start.coins) || !t.events.length) return false;
    const shifts = t.events.filter(e => e.kind === "shift");
    if (shifts.length !== (t.withdrawal ? 1 : 0)) return false;
    turn++;
    if (t.withdrawal) {
      front += shifts[0]!.gain;
      const { board } = t.withdrawal;
      if (board.front !== front || board.round !== round || board.turn !== turn || !bothPurses(board.coins)) return false;
      round++;
      turn = 1;
    }
  }
  const last = turns.at(-1)?.withdrawal;
  if (last && !forfeit) return false;
  if (!end.duringDeployment && !bothPurses(end.board.coins)) return false;
  if (end.duringDeployment && (turn !== 1 || end.board.reserve.length || Object.keys(end.board.coins).length ||
      end.board.units.some(u => u.source !== "survivor"))) return false;
  const expected = last && !end.duringDeployment && end.board.round === last.board.round ? last.board : { round, turn };
  return end.board.round === expected.round && end.board.turn === expected.turn && end.board.front === front;
}

export function parseReplay(value: unknown): Replay {
  if (record(value) && typeof value.formatVersion === "number" && value.formatVersion !== REPLAY_VERSION) {
    throw new Error("This replay uses an unsupported format version.");
  }
  if (!record(value) || !isWarSettings(value.settings) || !schema(value.settings)(value) || !continuous(value as Replay)) {
    throw new Error("This file is missing or contains invalid Crownfront replay data.");
  }
  return value as Replay;
}

export async function readReplay(file: Blob): Promise<Replay> {
  if (file.size > MAX_REPLAY_FILE_BYTES) throw new Error("Choose a replay file up to 8 MiB.");
  if (typeof DecompressionStream === "undefined") throw new Error("This browser cannot decompress replay files.");
  const reader = file.stream().pipeThrough(new DecompressionStream("gzip")).getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let bytes = 0;
  let json = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_REPLAY_BYTES) {
        await reader.cancel();
        break;
      }
      json += decoder.decode(value, { stream: true });
    }
    json += decoder.decode();
  } catch {
    throw new Error("Could not unpack this replay. Choose a complete .cfr file.");
  }
  if (bytes > MAX_REPLAY_BYTES) throw new Error("This replay expands beyond the 32 MiB limit.");
  let data: unknown;
  try { data = JSON.parse(json); }
  catch { throw new Error("Could not read this replay. Choose a Crownfront .cfr file."); }
  return parseReplay(data);
}
