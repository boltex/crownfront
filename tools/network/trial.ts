import { onlineLimits } from "../../server/online.js";
import { withServer } from "./loopback.js";
import { defaults, practice, room, type Options } from "./scenario.js";

export function validate(options: Options) {
  const range = (name: keyof Options, low: number, high: number) => {
    const value = options[name];
    if (!Number.isInteger(value) || value < low || value > high) {
      throw new Error(name + " must be an integer from " + low + " to " + high + ".");
    }
  };
  range("rooms", 1, onlineLimits.rooms);
  range("spectators", 0, onlineLimits.spectators);
  range("practice", 0, onlineLimits.sessions);
  range("downloads", 0, onlineLimits.downloads);
  range("turns", 1, 6);
  range("followers", 0, 12);
  range("goldMs", 0, 600);
  range("redMs", 0, 600);
  range("dropMs", 0, 6000);
  if (options.rooms * (options.spectators + 2) > onlineLimits.sockets) {
    throw new Error("Players and spectators exceed the online socket limit of " + onlineLimits.sockets + ".");
  }
}

export function distribution(values: number[]) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (p: number) => sorted[Math.ceil(sorted.length * p) - 1]!;
  return { count: sorted.length, min: sorted[0]!, p50: percentile(0.5), p95: percentile(0.95), max: sorted.at(-1)! };
}

export async function runTrial(options: Options = defaults) {
  validate(options);
  return withServer(options.downloads > 0, async net => {
    const background = await Promise.all(Array.from({ length: options.practice }, (_, i) => practice(net, i)));
    const pulse = () => background.forEach(session => session.turn());
    const arenaMs: number[] = [];
    let wave = Promise.resolve();
    function orders() {
      pulse();
      // Keep transfers off the player's critical path. Limit compression
      // concurrency even if the next window opens before a download ends.
      wave = wave.then(async () => {
        await Promise.all(Array.from({ length: options.downloads }, async (_, i) => {
          const start = performance.now();
          await net.post("203.0.113." + (i + 1), "/api/replay", { key: net.sample!.key });
          arenaMs.push(performance.now() - start);
        }));
      });
      void wave.catch(() => {}); // Propagate at the join below.
    }
    const results = await Promise.all(Array.from({ length: options.rooms }, (_, i) =>
      room(net, i, options, i === 0 ? orders : undefined)));
    await wave;
    // Respect the production compression budget, even at full room count.
    pulse();
    const downloads = [];
    for (let i = 0; i < results.length; i += onlineLimits.downloads) {
      const batch = results.slice(i, i + onlineLimits.downloads);
      downloads.push(...await Promise.all(batch.map(r => r.download())));
    }
    const hard = (await Promise.all(background.map(session => session.results()))).flat();
    function player(side: "gold" | "red") {
      const samples = results.flatMap(r => r[side]);
      return { rttMs: distribution(samples.map(s => s.rttMs)), windowMs: distribution(samples.map(s => s.windowMs)) };
    }
    const recoveries = results.flatMap(r => r.recovery ? [r.recovery] : []);
    return {
      options, wars: results.length, spectators: results.length * options.spectators,
      gold: player("gold"), red: player("red"),
      resumeMs: distribution(recoveries.map(r => r.resumeMs)),
      advancedWhileOffline: recoveries.filter(r => r.advanced).length,
      practiceMs: distribution(hard), replayMs: distribution(downloads.map(file => file.ms)),
      arenaMs: distribution(arenaMs), arenaTurns: net.sample?.turns ?? 0,
      replayBytes: downloads.reduce((sum, file) => sum + file.bytes, 0),
    };
  });
}
