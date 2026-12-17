import { createApp } from "./http.js";

const server = createApp();
const port = Number(process.env.PORT ?? 4317);
server.listen(port, "127.0.0.1", () => {
  console.log("Crownfront is ready at http://127.0.0.1:" + port);
});
