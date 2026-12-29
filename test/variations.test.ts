import assert from "node:assert/strict";
import { test } from "node:test";
import { easy } from "../server/ai.js";
import { experiments, openings } from "../server/openings.js";
import { compareVariations } from "../tools/arena/variations.js";
import { maxSeed } from "../tools/arena/war.js";

const options = { seed: 29, opponents: { gold: easy, red: easy } };

test("each experiment changes one aspect of its original without changing the King", () => {
  const ids = [...openings, ...experiments].map(o => o.id);
  assert.equal(ids.length, new Set(ids).size);
  for (const base of openings) {
    const family = experiments.filter(o => o.id.startsWith(base.id + "-"));
    assert.equal(family.length, 4);
    for (const o of family) {
      assert.equal(o.king, base.king);
      assert.notDeepEqual(o.purchases, base.purchases);
      const a = base.purchases, b = o.purchases;
      if (o.id.endsWith("-order")) {
        assert.deepEqual([...a].sort(), [...b].sort());
      } else if (o.id.endsWith("-position")) {
        assert.deepEqual(a.map(p => p[0]), b.map(p => p[0]));
        assert.deepEqual(a.flatMap(p => p.slice(1)).sort(), b.flatMap(p => p.slice(1)).sort());
      } else if (o.id.endsWith("-unit")) {
        assert.deepEqual(a.map(p => p.slice(1)), b.map(p => p.slice(1)));
        assert.equal(a.filter((p, i) => p[0] !== b[i]![0]).length, 1);
      } else {
        const common = Math.min(a.length, b.length);
        assert.equal(Math.abs(a.length - b.length), 1);
        assert.deepEqual(a.slice(0, common), b.slice(0, common));
      }
    }
  }
});

test("screening and validation use matched seats, separate seeds and whole-war points", () => {
  const row = compareVariations(options, "pack", 2)[0]!;
  const schedule = (r: typeof row.screening[number]) => r.cases.map(c => [c.seed, c.rival, c.side]);
  const base = row.screening[0]!;
  assert.equal(base.cases.length, openings.length * 4);
  assert.equal(row.screening.length, 5);
  for (const trial of row.screening) {
    assert.deepEqual(schedule(trial), schedule(base));
    assert.equal(trial.points, trial.wins + trial.draws / 2);
    assert.equal(trial.wins, trial.goldWins + trial.redWins);
  }
  const v = row.validation!;
  const best = row.screening.slice(1).sort((a, b) => b.points - a.points)[0]!;
  assert.equal(v.result.id, best.id);
  assert.deepEqual(schedule(v.control), schedule(v.result));
  assert.ok(v.control.cases.every(c => c.rival === "random" && c.seed >= options.seed + 2 * openings.length));
  assert.equal(v.better + v.worse + v.tied + v.skipped, 4);
  assert.equal(v.gain, v.result.points - v.control.points);
  assert.equal(v.promising, best.points > base.points && v.gain > 0);
});

test("a truncated screen cannot select a winner and invalid ranges fail before playing", () => {
  const [row] = compareVariations({ ...options, maxTurns: 1 }, "arcane", 1);
  assert.equal(row!.validation, null);
  assert.ok(row!.screening.every(s => s.unfinished === s.cases.length));
  assert.throws(() => compareVariations(options, "unknown", 1), /opening/);
  assert.throws(() => compareVariations({ ...options, seed: maxSeed }, "all", 1), /range/);
});
