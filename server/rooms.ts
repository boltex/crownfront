import { randomInt, randomUUID } from "node:crypto";
import type { IncomingMessage, Server } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { other, type Side } from "../shared/board.js";
import type { RoomMessage } from "../shared/protocol.js";
import { isWarSettings, type WarSettings } from "../shared/settings.js";
import { Match } from "./match.js";
import { record } from "./player.js";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const roomCode = () => Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join("");
const sides = ["gold", "red"] as const;
type Seat = { token: string; socket?: WebSocket };

function send(socket: WebSocket | undefined, message: RoomMessage) {
  if (socket?.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount > 2_000_000) return socket.terminate();
  socket.send(JSON.stringify(message));
}

// A room owns seat credentials and timers. Match alone decides which commands
// are legal and what each seat can see. A room code can only claim a free seat.
class Room {
  private seats: Partial<Record<Side, Seat>> = {};
  private match?: Match;
  private timer?: NodeJS.Timeout;
  private expiry?: NodeJS.Timeout;

  constructor(readonly code: string, private settings: WarSettings, private remove: () => void) {}

  join(socket: WebSocket, side: Side) {
    this.seats[side] = { token: randomUUID() };
    this.connect(socket, side);
  }

  get vacancy() {
    return sides.find(side => !this.seats[side] && this.seats[other(side)]?.socket);
  }

  resume(socket: WebSocket, token: string) {
    const side = sides.find(s => this.seats[s]?.token === token);
    if (!side || this.seats[side]!.socket) return false;
    this.connect(socket, side);
    return true;
  }

  private connect(socket: WebSocket, side: Side) {
    clearTimeout(this.expiry);
    const seat = this.seats[side]!;
    seat.socket = socket;
    send(socket, { type: "seat", code: this.code, side, token: seat.token });
    const opponent = this.seats[other(side)]?.socket;
    const resuming = !!this.match;
    if (opponent && !this.match) this.match = new Match(this.settings, performance.now());
    if (this.match) {
      send(opponent, { type: "presence", connected: true });
      send(socket, { type: "presence", connected: !!opponent });
      this.tick(resuming ? side : undefined);
    }

    socket.on("close", () => {
      if (seat.socket !== socket) return;
      delete seat.socket;
      const peer = this.seats[other(side)]?.socket;
      if (peer) send(peer, { type: "presence", connected: false });
      else this.expiry = setTimeout(() => this.dispose(), 10 * 60_000).unref();
    });
    socket.on("message", (data, binary) => {
      if (seat.socket !== socket) return;
      const message = parse(data.toString(), binary);
      if (message?.type === "leave") {
        if (this.match?.timing.finished) socket.close();
        else this.dispose();
      } else if (message?.type === "command" && this.match && record(message.command)) {
        this.tick(side, message.command);
      } else {
        send(socket, { type: "error", message: "Unexpected room message." });
      }
    });
  }

  // Both sockets receive phase changes. Private edits and acknowledgements
  // only go to the sender, so even the timing of an order stays private.
  private tick(sender?: Side, command?: unknown) {
    const match = this.match!;
    const previous = match.timing.phaseId;
    const now = performance.now();
    let status = 200;
    if (sender && command) status = match.apply(sender, command, now);
    else match.advanceTo(now);
    const { phaseId, deadline } = match.timing;
    for (const side of sides) {
      const socket = this.seats[side]?.socket;
      if (!socket || (sender && side !== sender && previous === phaseId)) continue;
      const error = sender !== side || status === 200 ? undefined :
        status === 409 ? "The position has changed. Your board is up to date." : "That action is unavailable.";
      send(socket, { type: "state", view: match.view(side), now, error });
    }
    if (sender && previous === phaseId) return;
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
    this.remove();
    clearTimeout(this.timer);
    clearTimeout(this.expiry);
    for (const seat of Object.values(this.seats)) {
      const socket = seat.socket;
      delete seat.socket;
      send(socket, { type: "closed", message: "The room was closed." });
      socket?.close();
    }
  }
}

function parse(text: string, binary: boolean) {
  if (binary) return;
  try {
    const value: unknown = JSON.parse(text);
    if (record(value)) return value;
  } catch { /* Invalid input is rejected by the caller. */ }
}

export function attachRooms(server: Server) {
  const rooms = new Map<string, Room>();
  const sockets = new WebSocketServer({
    server, path: "/api/room", maxPayload: 4096,
    verifyClient: ({ origin, req }: { origin: string; req: IncomingMessage }) => origin === "http://" + req.headers.host,
  });
  sockets.on("connection", socket => {
    socket.on("error", () => socket.terminate());
    const timeout = setTimeout(() => socket.close(), 10_000).unref();
    socket.once("close", () => clearTimeout(timeout));
    socket.once("message", (data, binary) => {
      clearTimeout(timeout);
      function reject(message: string) {
        send(socket, { type: "error", message });
        socket.close();
      }
      const input = parse(data.toString(), binary);
      if (input?.type === "create") {
        if (!isWarSettings(input.settings) || (input.playerSide !== "gold" && input.playerSide !== "red")) {
          return reject("Invalid war settings.");
        }
        if (rooms.size >= 64) return reject("No more rooms available.");
        let code = roomCode();
        while (rooms.has(code)) code = roomCode();
        const room = new Room(code, input.settings, () => rooms.delete(code));
        rooms.set(code, room);
        return room.join(socket, input.playerSide);
      }
      if (typeof input?.code !== "string") return reject("Enter a room code.");
      const room = rooms.get(input.code.trim().toUpperCase());
      if (input.type === "resume") {
        if (typeof input.token !== "string" || !room?.resume(socket, input.token)) {
          reject("This seat is unavailable. The room may have closed or the seat is open in another tab.");
        }
      } else if (input.type === "join" && room?.vacancy) {
        room.join(socket, room.vacancy);
      } else {
        reject(room ? "This room has no open seat." : "Room not found. Check the code and try again.");
      }
    });
  });
  server.on("close", () => {
    for (const room of rooms.values()) room.dispose();
    sockets.close();
  });
}
