import { randomBytes, randomInt, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { promisify } from "node:util";
import { WebSocket, WebSocketServer, type RawData } from "ws";
import { other, type Side } from "../shared/board.js";
import type { OwnSeat, RoomInfo, RoomMessage } from "../shared/protocol.js";
import type { AuthApi } from "./accounts/http.js";
import { isWarSettings, type WarSettings } from "../shared/settings.js";
import { Match } from "./match.js";
import type { WarResults } from "./results.js";
import { ReplayArchive } from "./replay.js";
import { record } from "./player.js";
import { allowsLan, type Lan } from "./network.js";
import { Bucket, Online, type Visitor } from "./online.js";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const roomCode = () => Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
const sides = ["gold", "red"] as const;
type Seat = {
  side: Side; name: string; token: string; socket?: WebSocket; owner?: string;
  rematch: boolean; expired: boolean; grace?: NodeJS.Timeout;
};

// Only the account preview registers identities. Keep credentials and owner
// IDs out of public room data, even when the two sides swap on a rematch.
const identities = new WeakMap<WebSocket, {
  read: ReturnType<AuthApi["sessionReader"]>; owner: string; name: string; sessionId: string;
}>();

function active(socket: WebSocket, touch = false) {
  if (socket.readyState !== WebSocket.OPEN) return false;
  const identity = identities.get(socket);
  if (!identity || identity.read(touch)?.id === identity.sessionId) return true;
  socket.close(4401, "Sign in required");
  return false;
}

const derive = promisify(scrypt);
async function passwordCheck(password: string) {
  if (!password) return;
  const salt = randomBytes(16);
  const hash = await derive(password, salt, 32) as Buffer;
  return async (candidate: string) => timingSafeEqual(hash, await derive(candidate, salt, 32) as Buffer);
}

function send(socket: WebSocket | undefined, message: RoomMessage) {
  if (!socket || !active(socket)) return;
  if (socket.bufferedAmount > 2_000_000) return socket.terminate();
  socket.send(JSON.stringify(message));
}

function rejectSocket(socket: WebSocket, message: string) {
  send(socket, { type: "error", message });
  socket.close();
}

function parse(text: string, binary: boolean) {
  if (binary) return;
  try {
    const value: unknown = JSON.parse(text);
    if (record(value)) return value;
  } catch { /* Invalid input is rejected by the caller. */ }
}

// Membership, reconnects and votes belong to the room. Only Match resolves
// turns. Never include private commands, credentials or timestamps in the list.
class Room {
  private seats: Partial<Record<Side, Seat>> = {};
  private watchers = new Set<WebSocket>();
  private match?: Match;
  private timer?: NodeJS.Timeout;
  private ready = false;
  private revision = 1;
  private war = 0;
  private removed = false;
  private readers?: Set<string>;
  private ranked?: RoomInfo["ranked"];

  constructor(readonly code: string, private name: string, private host: Side, private settings: WarSettings,
      readonly check: Awaited<ReturnType<typeof passwordCheck>>, private graceMs: number,
      private changed: () => void, private remove: () => void, private archive: ReplayArchive,
      private results?: WarResults) {}

  get info(): RoomInfo {
    const seats: RoomInfo["seats"] = {};
    for (const side of sides) {
      const seat = this.seats[side];
      if (seat) seats[side] = { name: seat.name, online: !!seat.socket, rematch: seat.rematch, expired: seat.expired };
    }
    return {
      code: this.code, name: this.name, host: this.host, settings: this.settings, locked: !!this.check,
      status: !this.match ? "waiting" : this.match.timing.finished ? "finished" : "playing",
      revision: this.revision, war: this.war, ready: this.ready, spectators: this.watchers.size, seats,
      ranked: this.ranked, ratingChanges: this.match?.ratingChanges,
    };
  }

  private announce() {
    const info = this.info;
    for (const seat of Object.values(this.seats)) send(seat.socket, { type: "room", info, side: seat.side });
    for (const socket of this.watchers) send(socket, { type: "room", info, side: "spectator" });
    this.changed();
  }

  ownSeat(owner: string): OwnSeat | undefined {
    const seat = Object.values(this.seats).find(s => s.owner === owner && !s.expired);
    if (seat) return { code: this.code, side: seat.side, online: !!seat.socket };
  }

  private seat(side: Side, socket: WebSocket, name: string): Seat {
    return { side, name, owner: identities.get(socket)?.owner, token: randomUUID(), rematch: false, expired: false };
  }

  // Both seats are assigned by the server before the first announcement.
  // No host controls or partially filled room are ever offered to clients.
  pair(gold: WebSocket, red: WebSocket) {
    const pair = { gold, red };
    const results = this.results;
    if (!results) throw new Error("Ranked play requires accounts.");
    const players = { gold: identities.get(gold)!, red: identities.get(red)! };
    for (const side of sides) {
      this.seats[side] = this.seat(side, pair[side], players[side].name);
    }
    this.ranked = { gold: results.rank(players.gold.owner), red: results.rank(players.red.owner) };
    this.start(pair);
  }

  join(socket: WebSocket, name: string) {
    const side = this.seats[this.host] ? other(this.host) : this.host;
    if (this.match || this.seats[side] || (side !== this.host && !this.seats[this.host]?.socket)) return false;
    const seat = this.seat(side, socket, name);
    this.seats[side] = seat;
    this.connect(socket, seat);
    return true;
  }

  // Refresh uses the tab ticket. A signed-in owner can also explicitly
  // recover a disconnected seat from the lobby after losing the tab.
  resume(socket: WebSocket, token?: string) {
    const owner = identities.get(socket)?.owner;
    if (!owner && !token) return false;
    const seat = Object.values(this.seats).find(s => s.owner === owner && (!token || s.token === token));
    if (!seat || seat.socket || seat.expired) return false;
    if (owner) seat.token = randomUUID();
    this.connect(socket, seat);
    return true;
  }

  private connect(socket: WebSocket, seat: Seat, announce = true) {
    clearTimeout(seat.grace);
    seat.socket = socket;
    send(socket, { type: "seat", code: this.code, side: seat.side, token: seat.token });
    if (announce) {
      this.announce();
      if (this.match) this.tick(seat.side);
    }
    socket.on("close", () => {
      if (seat.socket === socket) this.depart(seat, false);
    });
    socket.on("message", (data, binary) => {
      if (socket.readyState !== WebSocket.OPEN || seat.socket !== socket) return;
      const message = parse(data.toString(), binary);
      if (message?.type === "cancelRanked" && this.ranked) {
        // Pairing won the race. A late cancellation is never a concession.
        return;
      }
      if (message?.type === "leave") {
        this.depart(seat, true);
        socket.close();
      } else if (!message || !this.handle(seat, message)) {
        send(socket, { type: "declined", message: "This action is no longer available." });
      }
    });
  }

  watch(socket: WebSocket) {
    this.watchers.add(socket);
    const owner = identities.get(socket)?.owner;
    if (owner) this.readers?.add(owner);
    this.announce();
    // A spectator gets a detached public snapshot, never a player ticket.
    if (this.match) send(socket, { type: "state", view: this.match.view(), now: performance.now() });
    socket.on("message", (data, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return;
      if (parse(data.toString(), binary)?.type === "leave") socket.close();
      else send(socket, { type: "declined", message: "Spectators can only watch." });
    });
    socket.on("close", () => {
      if (this.watchers.delete(socket)) this.announce();
    });
  }

  private handle(seat: Seat, message: Record<string, unknown>) {
    const peer = this.seats[other(seat.side)];
    if (!this.match) {
      if (message.revision !== this.revision) return false;
      if (message.type === "settings" && seat.side === this.host && isWarSettings(message.settings)) {
        this.settings = message.settings;
        this.revision++;
        this.ready = false;
      } else if (message.type === "ready" && seat.side !== this.host && typeof message.ready === "boolean") {
        this.ready = message.ready;
      } else if (message.type === "start" && seat.side === this.host && this.ready && peer?.socket) {
        this.start();
        return true;
      } else return false;
      this.announce();
      return true;
    }

    // Commands delayed across a rematch cannot apply to the new war, even
    // when both wars have the same phase number and seat sequence.
    if (message.war !== this.war) return false;
    if (message.type === "command" && record(message.command)) {
      this.tick(seat.side, message.command);
    } else if (message.type === "claim" && peer?.expired && !this.match.timing.decided) {
      this.forfeit(seat.side, "disconnect");
    } else if (message.type === "concede" && this.ranked && !this.match.timing.decided) {
      this.forfeit(other(seat.side), "concession");
    } else if (message.type === "rematch" && !this.ranked && this.match.timing.finished && peer?.socket &&
        typeof message.vote === "boolean") {
      seat.rematch = message.vote;
      if (seat.rematch && peer.rematch) {
        this.seats = { gold: this.seats.red!, red: this.seats.gold! };
        for (const side of sides) this.seats[side]!.side = side;
        this.host = other(this.host);
        this.start();
      } else this.announce();
    } else return false;
    return true;
  }

  private start(pair?: Record<Side, WebSocket>) {
    this.war++;
    this.ready = false;
    for (const seat of Object.values(this.seats)) seat.rematch = false;
    // A rematch has a fresh audience. Joining the lobby or a later war
    // never grants access to a previous recording.
    const gold = this.seats.gold!.owner;
    const red = this.seats.red!.owner;
    this.readers = gold && red ? new Set([gold, red]) : undefined;
    for (const watcher of this.watchers) {
      const owner = identities.get(watcher)?.owner;
      if (owner && active(watcher)) this.readers?.add(owner);
    }
    // Only the queue supplies a pair. User-created rooms are always casual.
    const tracking = this.results && {
      store: this.results,
      ranked: pair ? { gold: gold!, red: red! } : undefined,
      hasPlayer: () => sides.some(side => this.seats[side]?.socket?.readyState === WebSocket.OPEN),
    };
    this.match = new Match(this.settings, performance.now(), {
      name: this.name, gold: this.seats.gold!.name, red: this.seats.red!.name,
    }, this.archive, this.readers, tracking);
    if (pair) for (const side of sides) this.connect(pair[side], this.seats[side]!, false);
    this.announce();
    this.tick();
  }

  private depart(seat: Seat, leaving: boolean) {
    delete seat.socket;
    seat.rematch = false;
    if (!this.match) this.ready = false;
    if (leaving) return this.expire(seat, true);
    seat.grace = setTimeout(() => this.expire(seat, false), this.graceMs).unref();
    this.announce();
  }

  private expire(seat: Seat, leaving: boolean) {
    const peer = this.seats[other(seat.side)];
    seat.expired = true;
    if (!this.match) {
      if (seat.side === this.host) return this.dispose();
      delete this.seats[seat.side];
    } else {
      if (!peer || peer.expired) return this.dispose();
      if (leaving && !this.match.timing.decided) return this.forfeit(peer.side, "concession");
    }
    this.announce();
  }

  private forfeit(winner: Side, reason: "concession" | "disconnect") {
    clearTimeout(this.timer);
    this.match!.awardForfeit(winner, reason);
    this.announce();
    this.tick();
  }

  // Only phase changes go to both seats and watchers. Private edits and
  // acknowledgements go to the sender, keeping even their timing private.
  private tick(sender?: Side, command?: unknown) {
    const match = this.match!;
    const previous = match.timing;
    const now = performance.now();
    let status = 200;
    if (sender && command) status = match.apply(sender, command, now);
    else match.advanceTo(now);
    const { phaseId, deadline, finished } = match.timing;
    const broadcast = !sender || previous.phaseId !== phaseId;
    if (finished && !previous.finished) this.announce();
    for (const side of sides) {
      const socket = this.seats[side]?.socket;
      if (!socket || (!broadcast && side !== sender)) continue;
      const error = sender !== side || status === 200 ? undefined :
        status === 409 ? "The position has changed. Your board is up to date." : "That action is unavailable.";
      send(socket, { type: "state", view: match.view(side), now, error });
    }
    if (!broadcast) return;
    if (this.watchers.size) {
      const view = match.view();
      for (const socket of this.watchers) send(socket, { type: "state", view, now });
    }
    clearTimeout(this.timer);
    if (deadline !== null) this.schedule(deadline);
  }

  private schedule(deadline: number) {
    this.timer = setTimeout(() => {
      if (performance.now() < deadline) this.schedule(deadline);
      else this.tick();
    }, Math.ceil(deadline - performance.now())).unref();
  }

  dispose() {
    if (this.removed) return;
    this.removed = true;
    this.remove();
    clearTimeout(this.timer);
    const sockets = [...this.watchers];
    this.watchers.clear();
    for (const seat of Object.values(this.seats)) {
      clearTimeout(seat.grace);
      if (seat.socket) sockets.push(seat.socket);
      delete seat.socket;
    }
    for (const socket of sockets) {
      send(socket, { type: "closed", message: "The room was closed." });
      socket.close();
    }
  }
}

function validName(value: unknown, max: number): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max && !/[\u0000-\u001f]/.test(value);
}

export function attachRooms(server: Server, graceMs = 60_000, network?: Lan | Online, archive = new ReplayArchive(),
    auth?: AuthApi) {
  const online = network instanceof Online ? network : undefined;
  const rooms = new Map<string, Room>();
  const lobby = new Set<WebSocket>();
  // With no rating bands or ready checks, every second arrival immediately
  // consumes the oldest request. FIFO needs at most one waiting account.
  let waiting: { socket: WebSocket; owner: string; visitor?: Visitor; cancel: (data: RawData, binary: boolean) => void } | undefined;

  function full(visitor?: Visitor) {
    return rooms.size >= (online?.limits.rooms ?? 64) ||
      (!!online && !!visitor && visitor.rooms >= online.limits.roomsPerIP);
  }

  function create(name: string, host: Side, settings: WarSettings,
      check: Awaited<ReturnType<typeof passwordCheck>>, ...visitors: (Visitor | undefined)[]) {
    let key = roomCode();
    while (rooms.has(key)) key = roomCode();
    // Two accounts behind the same router use a single room slot.
    const owners = new Set(visitors);
    for (const v of owners) if (v) v.rooms++;
    const room = new Room(key, name, host, settings, check, graceMs, changed, () => {
      rooms.delete(key);
      for (const v of owners) if (v) v.rooms--;
      changed();
    }, archive, auth?.wars);
    rooms.set(key, room);
    return room;
  }

  function dequeue() {
    const request = waiting;
    if (request) request.socket.off("message", request.cancel);
    waiting = undefined;
    return request;
  }

  function searchRanked(socket: WebSocket, owner: string, results: WarResults, visitor?: Visitor) {
    if (visitor && !visitor.create.take()) return rejectSocket(socket, "Please wait before seeking another opponent.");
    if (full(visitor)) return rejectSocket(socket, "No more rooms available.");
    const settings = results.rankedSettings;
    const first = dequeue();
    if (first && !full(first.visitor)) {
      const room = create("Ranked war", "gold", settings, undefined, first.visitor, visitor);
      try {
        if (randomInt(2)) room.pair(first.socket, socket);
        else room.pair(socket, first.socket);
      } catch (error) {
        room.dispose();
        rejectSocket(first.socket, "Unable to start ranked war.");
        throw error;
      }
      return;
    }
    if (first) rejectSocket(first.socket, "No more rooms available.");
    const rank = results.rank(owner);
    function cancel(data: RawData, binary: boolean) {
      if (waiting?.socket !== socket || parse(data.toString(), binary)?.type !== "cancelRanked") return;
      dequeue();
      send(socket, { type: "cancelled" });
      socket.close();
    }
    waiting = { socket, owner, visitor, cancel };
    socket.on("message", cancel);
    send(socket, { type: "queued", settings, rank });
  }

  function list() {
    return [...rooms.values()].map(room => room.info);
  }
  function ownSeat(socket: WebSocket) {
    const owner = identities.get(socket)?.owner;
    if (!owner) return;
    for (const room of rooms.values()) {
      const seat = room.ownSeat(owner);
      if (seat) return seat;
    }
  }
  function changed() {
    if (!lobby.size) return;
    const updates = list();
    for (const socket of lobby) send(socket, { type: "lobby", rooms: updates, ownSeat: ownSeat(socket) });
  }
  const admitted = new WeakMap<IncomingMessage, Visitor>();
  const sockets: WebSocketServer = new WebSocketServer({
    server, path: "/api/room", maxPayload: 4096,
    verifyClient: ({ origin, req }: { origin: string; req: IncomingMessage }) => {
      if (!(network instanceof Online)) {
        if (auth) return auth.allows(req, true) && !!auth.sessionReader(req)();
        return (!network || allowsLan(network, req)) && origin === "http://" + req.headers.host;
      }
      const visitor = network.client(req, true);
      if (!visitor || !visitor.upgrades.take() || visitor.sockets >= network.limits.socketsPerIP ||
          sockets.clients.size >= network.limits.sockets) return false;
      if (auth && !auth.sessionReader(req)()) return false;
      admitted.set(req, visitor);
      return true;
    },
  });
  online?.monitor(sockets);
  sockets.on("connection", (socket, req) => {
    socket.on("error", () => socket.terminate());
    if (auth) {
      const read = auth.sessionReader(req);
      const session = read();
      if (!session) return socket.close(4401, "Sign in required");
      identities.set(socket, { read, owner: session.account.id, name: session.account.displayName, sessionId: session.id });
      // Run before admission and command listeners. Closing sockets cannot act.
      socket.on("message", () => active(socket, true));
    }
    const visitor = admitted.get(req);
    if (visitor) {
      visitor.sockets++;
      socket.once("close", () => { visitor.sockets--; });
      // Register before any command listeners. They ignore closing sockets,
      // including the message that crossed the limit.
      const messages = new Bucket(40, 15);
      const check = () => {
        if (!messages.take() || !visitor.messages.take()) socket.terminate();
      };
      socket.on("message", check);
      socket.on("ping", check);
      socket.on("pong", check);
    }
    const timeout = setTimeout(() => socket.close(), 10_000).unref();
    socket.once("close", () => {
      clearTimeout(timeout);
      lobby.delete(socket);
      if (waiting?.socket === socket) dequeue();
    });
    const reject = (message: string) => rejectSocket(socket, message);
    async function enter(input: Record<string, unknown>) {
      const identity = identities.get(socket);
      if (identity && input.sessionId !== undefined && input.sessionId !== identity.sessionId) {
        return socket.close(4401, "Session changed");
      }
      if (input.type === "lobby") {
        lobby.add(socket);
        send(socket, { type: "lobby", rooms: list(), ownSeat: ownSeat(socket) });
        return;
      }
      const code = typeof input.code === "string" ? input.code.trim().toUpperCase() : "";
      const room = rooms.get(code);
      if (input.type === "resume" || input.type === "rejoin") {
        const ok = input.type === "rejoin" ? identity && room?.resume(socket)
          : typeof input.token === "string" && !!input.token && room?.resume(socket, input.token);
        if (!ok) {
          reject("This seat is no longer available or is open in another tab.");
        }
        return;
      }
      function conflict() {
        if (waiting && !active(waiting.socket)) dequeue();
        if (identity && waiting?.owner === identity.owner) return "Already seeking a ranked opponent in another tab.";
        if (ownSeat(socket)) return "You already have a multiplayer seat. Return to that war or leave it first.";
      }
      const occupied = input.type !== "watch" && conflict();
      if (occupied) return reject(occupied);
      if (input.type === "ranked") {
        if (!auth || !identity) return reject("Ranked play requires an account.");
        return searchRanked(socket, identity.owner, auth.wars, visitor);
      }
      const player = identity?.name ?? input.player;
      if (!validName(player, 20)) return reject("Choose a display name of up to 20 characters.");
      const password = input.password ?? "";
      if (typeof password !== "string" || password.length > 64) return reject("Invalid password.");
      if (input.type === "create") {
        if (!isWarSettings(input.settings) || (input.playerSide !== "gold" && input.playerSide !== "red") ||
            !validName(input.name, 40)) return reject("Check the war name and settings.");
        if (visitor && !visitor.create.take()) return reject("Please wait before creating another room.");
        if (full(visitor)) return reject("No more rooms available.");
        if (online && password && online.passwordJobs >= online.limits.passwordJobs) return reject("Server busy. Try again.");
        let check;
        if (online && password) online.passwordJobs++;
        try { check = await passwordCheck(password); }
        finally { if (online && password) online.passwordJobs--; }
        if (!active(socket)) return;
        const busy = conflict();
        if (busy) return reject(busy);
        if (full(visitor)) return reject("No more rooms available.");
        const created = create(input.name.trim(), input.playerSide, input.settings, check, visitor);
        created.join(socket, player.trim());
        return;
      }
      if (!room || (input.type !== "join" && input.type !== "watch")) return reject("Room not found.");
      if (room.check) {
        if (online && (online.passwordJobs >= online.limits.passwordJobs || !visitor?.passwords.take())) {
          return reject("Please wait before trying another room password.");
        }
        if (online) online.passwordJobs++;
        try {
          if (!await room.check(password)) return reject("Incorrect room password.");
        } finally { if (online) online.passwordJobs--; }
      }
      // Password verification may finish after another guest took the seat.
      if (!active(socket)) return;
      if (rooms.get(code) !== room) return reject("This room has closed.");
      if (input.type === "watch") {
        if (online && room.info.spectators >= online.limits.spectators) return reject("No spectator seats available.");
        room.watch(socket);
      } else {
        const busy = conflict();
        if (busy) return reject(busy);
        if (!room.join(socket, player.trim())) reject("This room has no open seat.");
      }
    }
    socket.once("message", (data, binary) => {
      clearTimeout(timeout);
      if (socket.readyState !== WebSocket.OPEN) return;
      const input = parse(data.toString(), binary);
      if (!input) return reject("Invalid request.");
      void enter(input).catch(() => reject("Unable to open the room."));
    });
  });
  // Recheck idle sockets too. Auth changes trigger an immediate sweep, and
  // the timer covers database changes from the CLI and natural expiry.
  function checkConnections() {
    for (const socket of sockets.clients) active(socket);
  }
  const sweep = auth && setInterval(checkConnections, 5000).unref();
  server.on("close", () => {
    clearInterval(sweep);
    for (const room of rooms.values()) room.dispose();
    sockets.close();
  });
  return checkConnections;
}
