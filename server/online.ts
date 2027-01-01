import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";
import { WebSocket, type WebSocketServer } from "ws";

// Starting limits for one small, single-process playtest server. Keep these
// separate from game balance, LAN settings and the portable file format.
export const onlineLimits = {
  sockets: 96, socketsPerIP: 12, spectators: 8, rooms: 12, roomsPerIP: 3,
  sessions: 16, sessionsPerIP: 4, idleMs: 30 * 60_000, heartbeatMs: 20_000,
  archiveBytes: 64 * 1024 * 1024, recordingBytes: 16 * 1024 * 1024,
  addresses: 4096, passwordJobs: 4, downloads: 2,
};

// Allow a short burst (several tabs, rapid deployment, etc.) and replenish
// continuously. Failed requests never move the next available token forward.
export class Bucket {
  private tokens: number;
  constructor(private capacity: number, private perSecond: number, private last = performance.now()) {
    this.tokens = capacity;
  }

  take(now = performance.now()) {
    this.tokens = Math.min(this.capacity, this.tokens + (now - this.last) * this.perSecond / 1000);
    this.last = now;
    if (this.tokens < 1) return false;
    this.tokens--;
    return true;
  }
}

export class Visitor {
  seen = performance.now();
  sockets = 0;
  rooms = 0;
  http = new Bucket(160, 40);
  practice = new Bucket(6, 1 / 10);
  replay = new Bucket(8, 1 / 3);
  upgrades = new Bucket(24, 2);
  create = new Bucket(5, 1 / 12);
  passwords = new Bucket(8, 1 / 5);
  authentication = new Bucket(10, 1 / 8);
  messages = new Bucket(100, 40);
  constructor(readonly ip: string) {}
}

export class Online {
  readonly origin: string;
  readonly host: string;
  private visitors = new Map<string, Visitor>();
  passwordJobs = 0;
  downloads = 0;

  static fromEnv(env: NodeJS.ProcessEnv) {
    const value = env.CROWNFRONT_MAX_SPECTATORS ?? String(onlineLimits.spectators);
    const spectators = Number(value);
    if (!/^\d+$/.test(value) || spectators > onlineLimits.sockets - 2) {
      throw new Error("CROWNFRONT_MAX_SPECTATORS must be an integer from 0 to " + (onlineLimits.sockets - 2) + ".");
    }
    return new Online(env.CROWNFRONT_ORIGIN, { ...onlineLimits, spectators });
  }

  constructor(origin: string | undefined, readonly limits = onlineLimits) {
    const url = origin && URL.canParse(origin) ? new URL(origin) : undefined;
    if (!url || url.protocol !== "https:" || (origin !== url.origin && origin !== url.origin + "/") ||
        !(/^[a-z0-9.-]+$/.test(url.hostname) || url.hostname.startsWith("["))) {
      throw new Error("Set CROWNFRONT_ORIGIN to one canonical HTTPS origin, e.g. https://play.example.org.");
    }
    this.origin = url.origin;
    this.host = url.host;
  }

  // Trust only a local proxy that overwrites these headers. Never take an
  // address from an appended X-Forwarded-For chain or derive the public
  // origin from Host. Normal navigations and same-origin GETs can omit Origin.
  client(req: IncomingMessage, upgrade = false) {
    const { headers } = req;
    const ip = headers["x-real-ip"];
    if (req.socket.remoteAddress !== "127.0.0.1" || headers.host !== this.host ||
        headers["x-forwarded-proto"] !== "https" || typeof ip !== "string" || !isIP(ip) || ip.includes("%")) return;
    if ((upgrade || req.method !== "GET" || headers.origin !== undefined) && headers.origin !== this.origin) return;
    const key = isIP(ip) === 6 ? new URL("http://[" + ip + "]").hostname : ip;
    let visitor = this.visitors.get(key);
    if (!visitor) {
      if (this.visitors.size >= this.limits.addresses) return;
      visitor = new Visitor(key);
      this.visitors.set(key, visitor);
    }
    visitor.seen = performance.now();
    return visitor;
  }

  prune(now: number) {
    for (const [ip, visitor] of this.visitors) {
      if (!visitor.sockets && !visitor.rooms && now - visitor.seen >= 5 * 60_000) this.visitors.delete(ip);
    }
  }

  // Ping even quiet lobbies and unlimited turns. Missing a pong enters the
  // usual seat recovery path. Browsers respond without a foreground tab.
  monitor(server: WebSocketServer) {
    const awaiting = new WeakSet<WebSocket>();
    server.on("connection", socket => socket.on("pong", () => awaiting.delete(socket)));
    const timer = setInterval(() => {
      this.prune(performance.now());
      for (const socket of server.clients) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (awaiting.has(socket)) socket.terminate();
        else {
          awaiting.add(socket);
          socket.ping();
        }
      }
    }, this.limits.heartbeatMs).unref();
    server.once("close", () => clearInterval(timer));
  }
}
