import { parseArgs } from "node:util";
import { createApp } from "./http.js";
import { easy } from "./ai.js";
import { withOpening } from "./openings.js";
import { smart } from "./smart.js";

const { values } = parseArgs({ options: { smart: { type: "boolean" }, opening: { type: "string" } } });
const opponent = withOpening(values.smart ? smart : easy, values.opening);
const server = createApp(opponent);
const port = Number(process.env.PORT ?? 4317);
server.listen(port, "127.0.0.1", () => {
  console.log("Crownfront is ready at http://127.0.0.1:" + port + " (" + opponent.name + ")");
});
