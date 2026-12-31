import { parseArgs } from "node:util";
import { defaults } from "./scenario.js";
import { runTrial } from "./trial.js";

const usage = `Crownfront network trial · isolated loopback only

npm run network -- [options]
  --rooms N        Simultaneous wars, 1–12 (default 3)
  --spectators N   Spectators per war, 0–8 (default 1, at most 96 total sockets)
  --turns N        Turns through the scripted surrender, 1–6 (default 3)
  --followers N    Recruits per army, 0–12 (default 4)
  --gold-ms N      Gold round-trip delay, 0–600 ms (default 20)
  --red-ms N       Red round-trip delay, 0–600 ms (default 250)
  --drop-ms N      Red offline after the first draft, 0–6000 ms (default 1000, 0 disables)
  --practice N     Concurrent Hard Practice sessions, 0–16 (default 1)
  --downloads N    Long Arena replays to fetch per turn, 0–2 (default 0)
  --json           Print a JSON report
  --help           Show these options`;

async function main() {
  const number = { type: "string" } as const;
  const { values } = parseArgs({ options: {
    rooms: number, spectators: number, turns: number, followers: number, practice: number, downloads: number,
    "gold-ms": number, "red-ms": number, "drop-ms": number, json: { type: "boolean" }, help: { type: "boolean" },
  } });
  if (values.help) return console.log(usage);
  function read(name: keyof typeof values, fallback: number) {
    const input = values[name];
    if (input === undefined) return fallback;
    if (typeof input !== "string" || !/^\d+$/.test(input)) throw new Error("--" + name + " expects an integer.");
    return Number(input);
  }
  const options = {
    rooms: read("rooms", defaults.rooms), spectators: read("spectators", defaults.spectators),
    turns: read("turns", defaults.turns), followers: read("followers", defaults.followers),
    goldMs: read("gold-ms", defaults.goldMs), redMs: read("red-ms", defaults.redMs),
    dropMs: read("drop-ms", defaults.dropMs), practice: read("practice", defaults.practice),
    downloads: read("downloads", defaults.downloads),
  };
  if (!values.json) console.log(`Crownfront network trial · wars ${options.rooms} · turns ${options.turns} · Hard sessions ${options.practice}
Simulated round trips · Gold ${options.goldMs} ms · Red ${options.redMs} ms · Red offline ${options.dropMs} ms`);
  const report = await runTrial(options);
  if (values.json) return console.log(JSON.stringify(report, null, 2));
  const { server, gold, red, practiceMs, replayMs, resumeMs } = report;
  console.log(`Verified ${report.wars} wars and replays, ${report.spectators} spectators and ${resumeMs?.count ?? 0} seat recoveries (${report.advancedWhileOffline} after a phase change).`);
  const rows = { "Gold draft RTT": gold.rttMs, "Red draft RTT": red.rttMs,
    "Gold usable window": gold.windowMs, "Red usable window": red.windowMs,
    "Red resume": resumeMs, "Hard Practice order": practiceMs, "Replay download": replayMs,
    "Arena download": report.arenaMs };
  console.table(Object.fromEntries(Object.entries(rows).flatMap(([name, row]) => row ? [[name,
    { samples: row.count, "min ms": row.min.toFixed(1), "p50 ms": row.p50.toFixed(1),
      "p95 ms": row.p95.toFixed(1), "max ms": row.max.toFixed(1) }]] : [])));
  console.log(`Server · ${(server.elapsedMs / 1000).toFixed(1)} s elapsed · ${server.cpuPercent.toFixed(1)}% of one core on average
Memory · ${server.initialRssMiB.toFixed(1)} MiB at start · ${server.peakRssMiB.toFixed(1)} MiB peak RSS
Event loop delay (10 ms sampling) · p95 ${server.loopP95Ms.toFixed(1)} ms · max ${server.loopMaxMs.toFixed(1)} ms`);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
