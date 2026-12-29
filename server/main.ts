import { createApp } from "./http.js";
import { easy } from "./ai.js";
import { smart } from "./smart.js";

const opponent = process.argv.includes("--smart") ? smart : easy;
const server = createApp(opponent);
const port = Number(process.env.PORT ?? 4317);
server.listen(port, "127.0.0.1", () => {
  console.log("Crownfront is ready at http://127.0.0.1:" + port + " (" + opponent.name + ")");
});
