import { parseArgs } from "node:util";
import { createApp } from "./http.js";
import { easy } from "./ai.js";
import { withOpening } from "./openings.js";
import { withReinforcements } from "./reinforcements.js";
import { smart } from "./smart.js";

const { values } = parseArgs({ options: {
  smart: { type: "boolean" }, opening: { type: "string" }, reinforcements: { type: "string" },
} });
const preset = values.smart || values.opening !== undefined || values.reinforcements !== undefined
  ? withOpening(withReinforcements(values.smart ? smart : easy, values.reinforcements), values.opening)
  : undefined;
const server = createApp(preset);
const port = Number(process.env.PORT ?? 4317);
server.listen(port, "127.0.0.1", () => {
  console.log("Crownfront is ready at http://127.0.0.1:" + port + " (" + (preset?.name ?? "Easy or Hard") + ")");
});
