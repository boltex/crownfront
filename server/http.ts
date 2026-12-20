import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Practice } from "./practice.js";

const files = new Map<string, [string, string]>([
  ["/", ["client/index.html", "text/html"]],
  ["/?debug=1", ["client/index.html", "text/html"]],
  ["/style.css", ["client/style.css", "text/css"]],
  ["/icons.svg", ["client/icons.svg", "image/svg+xml"]],
  ["/favicon.svg", ["client/favicon.svg", "image/svg+xml"]],
  ["/client/main.js", ["dist/client/main.js", "text/javascript"]],
  ["/client/audio.js", ["dist/client/audio.js", "text/javascript"]],
  ["/client/commands.js", ["dist/client/commands.js", "text/javascript"]],
  ["/client/playback.js", ["dist/client/playback.js", "text/javascript"]],
  ["/shared/board.js", ["dist/shared/board.js", "text/javascript"]],
  ["/shared/protocol.js", ["dist/shared/protocol.js", "text/javascript"]],
]);

export function createApp() {
  const sessions = new Map<string, { game: Practice; seen: number }>();
  return createServer(async (req, res) => {
    const path = req.url ?? "/";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'");
    function reply(code: number, data: unknown) {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    try {
      const asset = files.get(path);
      if (req.method === "GET" && asset) {
        const content = await readFile(new URL("../../" + asset[0], import.meta.url));
        res.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" });
        res.end(content);
        return;
      }
      if (req.method === "POST" && req.headers["content-type"] !== "application/json") {
        return reply(415, { error: "Expected JSON" });
      }
      if ((path === "/api/practice" || path === "/api/practice?debug=1") && req.method === "POST") {
        const id = randomUUID();
        const now = performance.now();
        for (const [key, session] of sessions) {
          if (now - session.seen > 30 * 60_000) sessions.delete(key);
        }
        if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
        const game = new Practice(path.endsWith("?debug=1"), now);
        sessions.set(id, { game, seen: now });
        return reply(201, game.view(id, now));
      }
      const id = /^\/api\/practice\/([a-f0-9-]+)$/.exec(path)?.[1];
      const session = id && sessions.get(id);
      if (!session) return reply(404, { error: "No such game" });
      let status = 200;
      if (req.method === "POST") {
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          body += chunk;
          if (body.length > 4096) return reply(413, { error: "Order too long" });
        }
        status = session.game.apply(JSON.parse(body), performance.now());
      } else if (req.method !== "GET") {
        return reply(405, { error: "Invalid method" });
      }
      session.seen = performance.now();
      reply(status, session.game.view(id, session.seen));
    } catch (error) {
      if (error instanceof SyntaxError) return reply(400, { error: "Malformed JSON" });
      console.error(error);
      reply(500, { error: "Internal error" });
    }
  });
}
