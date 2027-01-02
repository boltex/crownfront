import { parseArgs } from "node:util";
import { createApp } from "./http.js";
import { easy } from "./ai.js";
import { withOpening } from "./openings.js";
import { withReinforcements } from "./reinforcements.js";
import { smart } from "./smart.js";
import { selectLan } from "./network.js";
import { Online } from "./online.js";
import { AuthApi } from "./accounts/http.js";
import { registrationMode } from "./accounts/accounts.js";
import { openDatabase, openOnlineDatabase } from "./database/database.js";
import { requireProductionAccounts } from "./production.js";
import { isWarSettings } from "../shared/settings.js";

function rankedRules(json = process.env.CROWNFRONT_RANKED_SETTINGS) {
  if (json === undefined) return;
  const settings: unknown = JSON.parse(json);
  if (!isWarSettings(settings)) throw new Error("Invalid CROWNFRONT_RANKED_SETTINGS. Supply the full war settings as JSON.");
  return settings;
}

const { values } = parseArgs({ options: {
  smart: { type: "boolean" }, opening: { type: "string" }, reinforcements: { type: "string" },
  lan: { type: "boolean" }, online: { type: "boolean" }, address: { type: "string" },
  accounts: { type: "boolean" },
} });
const preset = values.smart || values.opening !== undefined || values.reinforcements !== undefined
  ? withOpening(withReinforcements(values.smart ? smart : easy, values.reinforcements), values.opening)
  : undefined;
function start() {
  requireProductionAccounts(values, process.env);
  if (values.online && (values.lan || values.address !== undefined || preset)) {
    throw new Error("--online cannot be combined with LAN or custom opponent options.");
  }
  if (!values.lan && values.address !== undefined) throw new Error("--address requires --lan.");
  if (values.accounts && values.lan) {
    throw new Error("Accounts require localhost or an HTTPS proxy.");
  }
  const lan = values.lan ? selectLan(values.address) : undefined;
  const online = values.online ? Online.fromEnv(process.env) : undefined;
  const host = lan?.address ?? "127.0.0.1";
  const port = Number(process.env.PORT ?? (lan ? 4318 : 4317));
  const mode = values.accounts ? registrationMode(process.env.CROWNFRONT_REGISTRATION) : undefined;
  if (online && mode === "open") throw new Error("Online registration requires invitations or closed mode.");
  const db = !mode ? undefined : online ? openOnlineDatabase(process.env.CROWNFRONT_DB)
    : openDatabase(process.env.CROWNFRONT_DB ?? "data/crownfront.sqlite");
  const server = createApp(preset, online ?? lan, db && mode ? new AuthApi(db, mode, online, rankedRules()) : undefined);
  if (db) {
    server.once("close", () => db.close());
    console.log("Account API enabled at /api/auth/ · registration " + mode);
  }
  server.on("error", error => {
    console.error("Cannot start Crownfront on " + host + ":" + port + ". " + error.message);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const bound = server.address();
    if (!bound || typeof bound === "string") return;
    const url = "http://" + host + (bound.port === 80 ? "" : ":" + bound.port);
    if (online) {
      console.log("Crownfront online · " + url + " awaiting a local HTTPS proxy for " + online.origin);
    } else if (lan) {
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
