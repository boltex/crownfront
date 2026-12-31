import { monitorEventLoopDelay } from "node:perf_hooks";
import { createApp } from "../../server/http.js";
import { Online } from "../../server/online.js";

// An isolated copy of the online app, with real clocks and normal limits.
// Keep test clients, artificial delays and replay parsing out of the samples.
if (!process.send) throw new Error("Start this server through npm run network.");
process.on("disconnect", () => process.exit());
const server = createApp(undefined, new Online("https://play.example.org"));
// Prepare an actual longer recording before starting the timed interval.
// Only the private runner receives its key, through the child process pipe.
async function arenaSample() {
  const { playWar } = await import("../arena/war.js");
  const { WarRecorder } = await import("../../server/replay.js");
  const { DEFAULT_SETTINGS } = await import("../../shared/settings.js");
  const settings = { ...DEFAULT_SETTINGS, width: 16, height: 10, coast: 10, startingCoins: { gold: 36, red: 36 } };
  const recorder = new WarRecorder(settings, {
    mode: "practice", name: "Arena", players: { gold: { name: "Gold" }, red: { name: "Red" } },
  }, server.replays);
  const war = playWar({ seed: 2, settings, onTurn(before, _, after) { recorder.record(before, after); } });
  if (!recorder.replayKey) throw new Error("Arena sample did not complete within recording limits.");
  return { key: recorder.replayKey, turns: war.turns };
}
const sample = process.argv.includes("--sample") ? await arenaSample() : undefined;
server.listen(0, "127.0.0.1", () => {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port.");
  const lag = monitorEventLoopDelay({ resolution: 10 });
  lag.enable();
  const baseline = process.memoryUsage().rss;
  const cpu = process.cpuUsage();
  const start = performance.now();
  process.send!({ port: address.port, sample });
  process.once("message", () => {
    const elapsedMs = performance.now() - start;
    const { user, system } = process.cpuUsage(cpu);
    lag.disable();
    const metrics = {
      elapsedMs, cpuMs: (user + system) / 1000, cpuPercent: (user + system) / (10 * elapsedMs),
      initialRssMiB: baseline / 2 ** 20, peakRssMiB: process.resourceUsage().maxRSS / 1024,
      loopP95Ms: lag.percentile(95) / 1e6, loopMaxMs: lag.max / 1e6,
    };
    process.send!(metrics);
  });
});

export type ServerMetrics = {
  elapsedMs: number; cpuMs: number; cpuPercent: number; initialRssMiB: number; peakRssMiB: number;
  loopP95Ms: number; loopMaxMs: number;
};
