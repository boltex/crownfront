import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { MAX_REPLAY_BYTES, MAX_REPLAY_FILE_BYTES } from "../shared/replay.js";
import { DEFAULT_SETTINGS, isWarSettings } from "../shared/settings.js";
import { Practice } from "./practice.js";
import { ReplayArchive } from "./replay.js";
import { attachRooms } from "./rooms.js";
import { allowsLan, type Lan } from "./network.js";
import { Online } from "./online.js";
import type { Opponent } from "./opponent.js";
import type { AuthApi } from "./accounts/http.js";

const compress = promisify(gzip);
const files = new Map<string, [string, string]>([
  ["/", ["client/index.html", "text/html"]],
  ["/?debug=1", ["client/index.html", "text/html"]],
  ["/style.css", ["client/style.css", "text/css"]],
  ["/icons.svg", ["client/icons.svg", "image/svg+xml"]],
  ["/favicon.svg", ["client/favicon.svg", "image/svg+xml"]],
  ["/client/main.js", ["dist/client/main.js", "text/javascript"]],
  ["/client/access.js", ["dist/client/access.js", "text/javascript"]],
  ["/client/room.js", ["dist/client/room.js", "text/javascript"]],
  ["/client/lobby.js", ["dist/client/lobby.js", "text/javascript"]],
  ["/client/setup.js", ["dist/client/setup.js", "text/javascript"]],
  ["/shared/settings.js", ["dist/shared/settings.js", "text/javascript"]],
  ["/client/audio.js", ["dist/client/audio.js", "text/javascript"]],
  ["/client/commands.js", ["dist/client/commands.js", "text/javascript"]],
  ["/client/playback.js", ["dist/client/playback.js", "text/javascript"]],
  ["/client/replay-files.js", ["dist/client/replay-files.js", "text/javascript"]],
  ["/client/read-replay.js", ["dist/client/read-replay.js", "text/javascript"]],
  ["/client/timeline.js", ["dist/client/timeline.js", "text/javascript"]],
  ["/client/viewer.js", ["dist/client/viewer.js", "text/javascript"]],
  ["/shared/replay.js", ["dist/shared/replay.js", "text/javascript"]],
  ["/client/lore.js", ["dist/client/lore.js", "text/javascript"]],
  ["/shared/board.js", ["dist/shared/board.js", "text/javascript"]],
  ["/shared/protocol.js", ["dist/shared/protocol.js", "text/javascript"]],
]);

export function createApp(preset?: Opponent, network?: Lan | Online, auth?: AuthApi) {
  const online = network instanceof Online ? network : undefined;
  const lan = network instanceof Online ? undefined : network;
  if (auth && (lan || auth.online !== online)) {
    throw new Error("Accounts require localhost or the same trusted HTTPS proxy policy.");
  }
  // Keep the browser and the loaded rules on the same build, even if a
  // later test run recompiles the client while this server is still running.
  const routes = new Map(files);
  if (auth) {
    routes.set("/client/accounts.js", ["dist/client/accounts.js", "text/javascript"]);
    routes.set("/client/standings.js", ["dist/client/standings.js", "text/javascript"]);
    routes.set("/client/administration.js", ["dist/client/administration.js", "text/javascript"]);
    routes.set("/accounts.css", ["client/accounts.css", "text/css"]);
    routes.set("/realm.svg", ["client/realm.svg", "image/svg+xml"]);
  }
  const assets = new Map([...routes].map(([path, [file, type]]) => {
    let content = readFileSync(new URL("../../" + file, import.meta.url));
    if (auth && type === "text/html") {
      content = Buffer.from(content.toString()
        .replace("</head>", '  <link rel="stylesheet" href="/accounts.css">\n</head>')
        .replace("<body>", '<body class="signed-out">')
        .replace("/client/main.js", "/client/accounts.js"));
    }
    if (preset && type === "text/html") {
      content = Buffer.from(content.toString().replace('id="difficulty"', 'id="difficulty" data-preset'));
    }
    return [path, { content, type }] as const;
  }));
  const replays = new ReplayArchive(online?.limits);
  const sessions = new Map<string, { game: Practice; seen: number; ip?: string; owner?: string }>();
  function expireSessions(now: number) {
    for (const [key, session] of sessions) {
      if (now - session.seen >= (online?.limits.idleMs ?? 30 * 60_000)) sessions.delete(key);
    }
  }
  const server = createServer(online ? {
    headersTimeout: 10_000, requestTimeout: 15_000, connectionsCheckingInterval: 5000,
  } : {}, async (req, res) => {
    const path = req.url ?? "/";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'" +
      (online ? "; connect-src 'self' wss://" + online.host : ""));
    function reply(code: number, data: unknown) {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    }
    try {
      if (lan && !allowsLan(lan, req)) return reply(403, { error: "Use the local network address printed by the server." });
      const visitor = online?.client(req);
      if (online && !visitor) return reply(403, { error: "Use the configured HTTPS address." });
      if (visitor && !visitor.http.take()) return reply(429, { error: "Too many requests. Please wait." });
      if (online && (path === "/?debug=1" || path === "/api/practice?debug=1")) {
        return reply(404, { error: "Developer mode is unavailable." });
      }
      const asset = assets.get(path);
      if (req.method === "GET" && asset) {
        res.writeHead(200, { "Content-Type": asset.type + "; charset=utf-8" });
        res.end(asset.content);
        return;
      }
      let input: unknown;
      if (req.method === "POST") {
        if (req.headers["content-type"] !== "application/json") return reply(415, { error: "Expected JSON" });
        const body: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          if (bytes > 4096) return reply(413, { error: "Request too long" });
          body.push(chunk);
        }
        input = JSON.parse(Buffer.concat(body).toString());
      }
      if (auth && path.startsWith("/api/auth/")) {
        await auth.handle(req, res, input, reply, visitor);
        if (req.method === "POST") checkConnections();
        return;
      }
      if (auth && !auth.allows(req, req.method !== "GET")) {
        return reply(403, { error: "Use the local Crownfront address." });
      }
      const readSession = auth?.sessionReader(req);
      const sessionId = req.headers["x-crownfront-session"];
      const identity = readSession?.(req.method === "POST");
      if (auth && (!identity || (sessionId !== undefined && identity.id !== sessionId))) {
        return reply(401, { error: "Sign in required." });
      }
      const owner = identity?.account.id;
      // Keep the access key out of URLs, filenames and the file itself.
      if (path === "/api/replay" && req.method === "POST") {
        if (visitor && !visitor.replay.take()) return reply(429, { error: "Please wait before downloading again." });
        if (online && online.downloads >= online.limits.downloads) return reply(503, { error: "Downloads busy." });
        const key = input && typeof input === "object" && "key" in input && input.key;
        const json = typeof key === "string" && replays.download(key, owner);
        if (!json) return reply(404, { error: "Replay unavailable" });
        if (Buffer.byteLength(json) > MAX_REPLAY_BYTES) return reply(413, { error: "Replay too large" });
        if (online) online.downloads++;
        let file;
        try { file = await compress(json); }
        finally { if (online) online.downloads--; }
        if (readSession && !readSession()) return reply(401, { error: "Sign in required." });
        if (file.length > MAX_REPLAY_FILE_BYTES) return reply(413, { error: "Replay too large" });
        res.writeHead(200, { "Content-Type": "application/octet-stream",
          "Content-Disposition": 'attachment; filename="Crownfront.cfr"', "Content-Length": file.length });
        res.end(file);
        return;
      }
      if ((path === "/api/practice" || path === "/api/practice?debug=1") && req.method === "POST") {
        if (!input || typeof input !== "object" || Array.isArray(input)) return reply(400, { error: "Expected game options" });
        const settings = "settings" in input ? input.settings : DEFAULT_SETTINGS;
        if (Object.keys(input).some(k => k !== "settings" && k !== "difficulty" && k !== "playerSide") || !isWarSettings(settings)) {
          return reply(400, { error: "Invalid war settings" });
        }
        const playerSide = "playerSide" in input ? input.playerSide : "gold";
        if (playerSide !== "gold" && playerSide !== "red") return reply(400, { error: "Invalid player side" });
        const difficulty = "difficulty" in input ? input.difficulty : preset ? "custom" : "easy";
        const opponent = difficulty === "easy" || difficulty === "hard" ? difficulty
          : difficulty === "custom" ? preset : undefined;
        if (!opponent) return reply(400, { error: "Invalid opponent difficulty" });
        const id = randomUUID();
        const now = performance.now();
        expireSessions(now);
        if (online && visitor) {
          if (!visitor.practice.take()) return reply(429, { error: "Please wait before starting another war." });
          // Quick rematches can reuse this tab's slot. Never evict another
          // player simply because the two of them share an IP address.
          const previous = req.headers["x-replace-practice"];
          if (typeof previous === "string") {
            const replaced = sessions.get(previous);
            if (replaced?.ip === visitor.ip && replaced.owner === owner) sessions.delete(previous);
          }
          const count = [...sessions.values()].filter(s => s.ip === visitor.ip).length;
          if (count >= online.limits.sessionsPerIP || sessions.size >= online.limits.sessions) {
            return reply(503, { error: "No Practice slots available. Try again later." });
          }
        } else if (sessions.size >= 64) sessions.delete(sessions.keys().next().value!);
        const game = new Practice(path.endsWith("?debug=1"), now, Math.random, settings, opponent, playerSide, replays, owner);
        sessions.set(id, { game, seen: now, ip: visitor?.ip, owner });
        return reply(201, game.view(id, now));
      }
      const id = /^\/api\/practice\/([a-f0-9-]+)$/.exec(path)?.[1];
      if (online) expireSessions(performance.now());
      const session = id && sessions.get(id);
      if (!session || session.owner !== owner) return reply(404, { error: "No such game" });
      if (req.method !== "GET" && req.method !== "POST") return reply(405, { error: "Invalid method" });
      const status = req.method === "POST" ? session.game.apply(input, performance.now()) : 200;
      session.seen = performance.now();
      reply(status, session.game.view(id, session.seen));
    } catch (error) {
      if (error instanceof SyntaxError) return reply(400, { error: "Malformed JSON" });
      console.error(error);
      reply(500, { error: "Internal error" });
    }
  });
  if (online) {
    server.maxConnections = online.limits.sockets + 128;
    const sweep = setInterval(() => expireSessions(performance.now()), 60_000).unref();
    server.once("close", () => clearInterval(sweep));
  }
  const checkConnections = attachRooms(server, undefined, network, replays, auth);
  return Object.assign(server, { replays });
}
