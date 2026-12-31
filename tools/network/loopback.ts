import { fork } from "node:child_process";
import { EventEmitter, on, once } from "node:events";
import { request } from "node:http";
import { setTimeout as wait } from "node:timers/promises";
import { WebSocket } from "ws";
import type { RoomMessage, RoomRequest } from "../../shared/protocol.js";
import type { ServerMetrics } from "./host.js";

// Emulate the upstream side of a local HTTPS proxy. Every connection goes
// to this run's ephemeral loopback port. No traffic goes to the header IPs.
function headers(ip: string) {
  return { host: "play.example.org", origin: "https://play.example.org",
    "x-forwarded-proto": "https", "x-real-ip": ip };
}

export class Loopback {
  private sockets = new Set<WebSocket>();
  constructor(private port: number, readonly sample?: { key: string; turns: number }) {}

  async open(ip: string, rtt: number, first: RoomRequest) {
    const socket = new WebSocket("ws://127.0.0.1:" + this.port + "/api/room", {
      headers: headers(ip), handshakeTimeout: 5000,
    });
    this.sockets.add(socket);
    socket.once("close", () => this.sockets.delete(socket));
    const peer = new Peer(socket, rtt);
    await once(socket, "open");
    await peer.send(first);
    return peer;
  }

  async post(ip: string, path: string, body: object, previous?: string) {
    const req = request({ host: "127.0.0.1", port: this.port, path, method: "POST",
      signal: AbortSignal.timeout(15_000), headers: { ...headers(ip), "content-type": "application/json",
        ...(previous && { "x-replace-practice": previous }) } });
    const response = once(req, "response");
    req.end(JSON.stringify(body));
    const [res] = await response;
    const chunks: Buffer[] = [];
    for await (const chunk of res) chunks.push(chunk);
    if (res.statusCode !== 200 && res.statusCode !== 201) throw new Error("Test request failed, HTTP " + res.statusCode);
    return Buffer.concat(chunks);
  }

  close() {
    for (const socket of this.sockets) socket.terminate();
  }
}

export class Peer {
  private inbox = new EventEmitter();
  private messages = on(this.inbox, "packet", { close: ["closed"] });
  constructor(private socket: WebSocket, private rtt: number) {
    // Timestamp on arrival. Messages queued behind another message on the
    // same trip must not each cost an extra half round trip.
    socket.on("message", data => this.inbox.emit("packet", data, performance.now() + Math.ceil(rtt / 2)));
    socket.on("error", () => socket.terminate());
    socket.once("close", () => this.inbox.emit("closed"));
  }

  async send(message: object) {
    const delay = Math.floor(this.rtt / 2);
    if (delay) await wait(delay);
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error("Connection lost before send.");
    this.socket.send(JSON.stringify(message));
  }

  async read<K extends RoomMessage["type"]>(type: K) {
    const timer = setTimeout(() => this.socket.terminate(), 15_000);
    try {
      while (true) {
        const next = await this.messages.next();
        if (next.done) throw new Error("Connection closed while waiting for " + type);
        const [data, due] = next.value;
        const remaining = Math.ceil(due - performance.now());
        if (remaining > 0) await wait(remaining);
        const message = JSON.parse(data.toString()) as RoomMessage;
        if ("message" in message) throw new Error(message.message);
        if (message.type === "state" && message.error) throw new Error(message.error);
        if (message.type === type) return message as RoomMessage & { type: K };
        // Presence notices can arrive at any time, including during a drop.
        if (message.type !== "room") throw new Error("Expected " + type + ", received " + message.type);
      }
    } finally { clearTimeout(timer); }
  }

  async drop() {
    const closed = once(this.socket, "close");
    this.socket.terminate();
    await closed;
  }
}

export async function withServer<T>(sampleWar: boolean, run: (net: Loopback) => Promise<T>) {
  const child = fork(new URL("./host.js", import.meta.url), sampleWar ? ["--sample"] : [], { execArgv: [] });
  let net: Loopback | undefined;
  const stopped = new Promise<never>((_, reject) => {
    child.once("exit", code => reject(new Error("Network test server stopped unexpectedly (" + code + ").")));
    child.once("error", reject);
  });
  async function receive() {
    const [message] = await Promise.race([once(child, "message", { signal: AbortSignal.timeout(10_000) }), stopped]);
    return message;
  }
  try {
    const { port, sample } = await receive();
    net = new Loopback(port, sample);
    const result = await Promise.race([run(net), stopped]);
    const metrics = receive();
    child.send("measure");
    return { ...result, server: await metrics as ServerMetrics };
  } finally {
    net?.close();
    if (child.connected) child.disconnect();
  }
}
