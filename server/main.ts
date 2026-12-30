import { parseArgs } from "node:util";
import { createApp } from "./http.js";
import { easy } from "./ai.js";
import { withOpening } from "./openings.js";
import { withReinforcements } from "./reinforcements.js";
import { smart } from "./smart.js";
import { selectLan } from "./network.js";

const { values } = parseArgs({ options: {
  smart: { type: "boolean" }, opening: { type: "string" }, reinforcements: { type: "string" },
  lan: { type: "boolean" }, address: { type: "string" },
} });
const preset = values.smart || values.opening !== undefined || values.reinforcements !== undefined
  ? withOpening(withReinforcements(values.smart ? smart : easy, values.reinforcements), values.opening)
  : undefined;
function start() {
  if (!values.lan && values.address !== undefined) throw new Error("--address requires --lan.");
  const lan = values.lan ? selectLan(values.address) : undefined;
  const host = lan?.address ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? (lan ? 4318 : 4317));
  const server = createApp(preset, lan);
  server.on("error", error => {
    console.error("Cannot start Crownfront on " + host + ":" + port + ". " + error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const bound = server.address();
    if (!bound || typeof bound === "string") return;
    const url = "http://" + host + (bound.port === 80 ? "" : ":" + bound.port);
    if (lan) {
      console.log("Crownfront LAN · Open this address on BOTH computers: " + url);
      console.log("The lobby is visible on this subnet. Use a trusted network. Press Ctrl+C to stop sharing.");
    } else console.log("Crownfront is ready at " + url + " (" + (preset?.name ?? "Easy or Hard") + ")");
  });
}

try {
  start();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
