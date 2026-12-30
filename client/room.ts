import { other, type Side } from "../shared/board.js";
import type { Command, PlayerMatchView, RoomMessage, RoomRequest, RoomTicket } from "../shared/protocol.js";
import type { WarSettings } from "../shared/settings.js";

const el = (id: string) => document.getElementById(id)!;
const dialog = el("room-dialog") as HTMLDialogElement;
const form = el("join-form") as HTMLFormElement;
const input = el("room-input") as HTMLInputElement;
const storageKey = "crownfront.seat";

// Only a room code is shared. Keep the reconnect credential in this tab,
// away from invite links, the clipboard and the other player's messages.
export function setupRooms(update: (code: string, view: PlayerMatchView, now: number, error?: string) => void,
    exit: (message: string) => void) {
  let socket: WebSocket | undefined;
  let ticket: RoomTicket | undefined;
  let retry: number | undefined;
  let inGame = false;
  let opponentOnline = false;

  function panel(title: string, hint: string, mode: "join" | "wait" | "connect") {
    el("room-title").textContent = title;
    el("room-hint").textContent = hint;
    el("room-error").textContent = "";
    form.hidden = mode !== "join";
    el("invite").hidden = mode !== "wait";
    el("cancel-room").textContent = inGame ? "Leave room" : "Cancel";
    if (!dialog.open) dialog.showModal();
    if (mode === "join") input.select();
  }

  function status() {
    el("room-status").textContent = "Room " + ticket!.code + (opponentOnline ? "" : " · Opponent offline");
  }

  function disconnect() {
    clearTimeout(retry);
    socket?.close();
    socket = undefined;
  }

  function leave(message = "") {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "leave" }));
    disconnect();
    sessionStorage.removeItem(storageKey);
    ticket = undefined;
    dialog.close();
    if (inGame) exit(message);
    else el("setup-error").textContent = message;
    inGame = false;
  }

  function connect(request: RoomRequest) {
    disconnect();
    const address = new URL("/api/room", location.href);
    address.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = socket = new WebSocket(address);
    ws.onopen = () => {
      if (ws === socket) ws.send(JSON.stringify(request));
    };
    ws.onmessage = event => {
      if (ws !== socket) return;
      const message: RoomMessage = JSON.parse(event.data);
      switch (message.type) {
        case "seat": {
          ticket = { code: message.code, token: message.token };
          sessionStorage.setItem(storageKey, JSON.stringify(ticket));
          const guest = other(message.side) === "gold" ? "Gold" : "Red";
          if (request.type === "create" || (request.type === "resume" && !inGame)) {
            panel("Waiting for " + guest, "Open Crownfront in a second window and choose Join room. Deployment starts when the code is entered.", "wait");
            el("room-code").textContent = ticket.code;
            el("copy-code").textContent = "Copy code";
          }
          break;
        }
        case "presence":
          opponentOnline = message.connected;
          status();
          break;
        case "state":
          dialog.close();
          inGame = true;
          status();
          update(ticket!.code, message.view, message.now, message.error);
          break;
        case "error":
          if (request.type === "join" && !ticket) {
            disconnect();
            join();
            el("room-error").textContent = message.message;
          } else leave(message.message);
          break;
        case "closed":
          leave(message.message);
          break;
      }
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      if (!ticket) return leave("Could not reach the room server.");
      panel("Reconnecting", "Restoring your seat. The server clock continues while you reconnect.", "connect");
      retry = window.setTimeout(resume, 1000);
    };
  }

  function join() {
    panel("Join a room", "Enter the six-character code from the other player to start deployment.", "join");
  }
  function resume() {
    const stored = sessionStorage.getItem(storageKey);
    if (!stored) return;
    ticket = JSON.parse(stored) as RoomTicket;
    panel("Reconnecting", "Restoring your seat.", "connect");
    connect({ type: "resume", ...ticket });
  }
  el("join-room").onclick = () => {
    input.value = "";
    join();
  };
  input.oninput = () => { el("room-error").textContent = ""; };
  form.onsubmit = event => {
    event.preventDefault();
    panel("Joining room", "Looking for an open seat…", "connect");
    connect({ type: "join", code: input.value.trim() });
  };
  el("copy-code").onclick = async () => {
    try {
      await navigator.clipboard.writeText(ticket!.code);
      el("copy-code").textContent = "Copied";
    } catch {
      el("room-error").textContent = "Select the code above to copy it.";
    }
  };
  el("cancel-room").onclick = () => leave();
  dialog.oncancel = event => {
    event.preventDefault();
    if (!inGame) leave();
  };
  window.addEventListener("pagehide", disconnect);
  window.addEventListener("pageshow", event => { if (event.persisted) resume(); });
  resume();

  return {
    host(settings: WarSettings, playerSide: Side) {
      panel("Creating room", "Preparing your invitation…", "connect");
      connect({ type: "create", settings, playerSide });
    },
    send(view: PlayerMatchView, command: Command) {
      if (socket?.readyState !== WebSocket.OPEN) return false;
      const { phaseId, sequence } = view;
      socket.send(JSON.stringify({ type: "command", command: { ...command, phaseId, sequence } }));
      return true;
    },
    leave,
  };
}
