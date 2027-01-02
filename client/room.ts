import type { Side } from "../shared/board.js";
import type { Command, PlayerMatchView, PublicMatchView, RoomInfo, RoomMessage, RoomRequest, RoomTicket } from "../shared/protocol.js";
import type { WarSettings } from "../shared/settings.js";
import { lobbyUI } from "./lobby.js";
import { account } from "./access.js";

const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const dialog = el("room-dialog") as HTMLDialogElement;
const form = el("host-form") as HTMLFormElement;
const storageKey = "crownfront.seat";

export function setupRooms(update: (id: string, view: PlayerMatchView | PublicMatchView, now: number, error?: string) => void,
    exit: () => Promise<void>, edit: Parameters<typeof lobbyUI>[3]) {
  let socket: WebSocket | undefined;
  let ticket: RoomTicket | undefined;
  let retry: number | undefined;
  let retryDelay = 1000;
  let info: RoomInfo | undefined;
  let side: Side | "spectator" = "spectator";
  let browsing = false;
  let searching = false;
  let queueClock: number | undefined;
  const cancelButton = el("cancel-room") as HTMLButtonElement;
  const ui = lobbyUI(connect, send, () => void leave(), edit);

  function send(message: object) {
    if (socket?.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function panel(title: string, hint: string, host = false) {
    el("room-title").textContent = title;
    el("room-hint").textContent = hint;
    form.hidden = !host;
    cancelButton.textContent = info ? "Leave room" : "Cancel";
    if (!dialog.open) dialog.showModal();
  }

  function disconnect() {
    endSearch();
    clearTimeout(retry);
    socket?.close();
    socket = undefined;
  }

  function endSearch() {
    searching = false;
    clearInterval(queueClock);
    el("ranked-search").hidden = true;
    cancelButton.disabled = false;
  }

  function cancelSearch() {
    disconnect();
    dialog.close();
    if (!el("lobby").hidden) browse();
  }

  function setup(human: boolean) {
    disconnect();
    browsing = false;
    el("lobby").hidden = true;
    el("setup").hidden = false;
    el("join-label").textContent = human ? "Back to lobby" : "Multiplayer";
    const opponent = human ? "player" : "easy";
    const choice = document.querySelector<HTMLInputElement>('#difficulty input[value="' + opponent + '"]')!;
    if (human || document.querySelector('#difficulty input:checked[value="player"]')) {
      choice.checked = true;
      choice.dispatchEvent(new Event("change", { bubbles: true }));
    }
    el("setup-error").textContent = "";
    window.scrollTo(0, 0);
  }

  function browse(message = "", invite = "") {
    browsing = true;
    ui.browse(invite);
    el("lobby-error").textContent = message;
    connect({ type: "lobby" });
  }

  async function leave(message = "") {
    if (info) send({ type: "leave" });
    disconnect();
    sessionStorage.removeItem(storageKey);
    ticket = info = undefined;
    dialog.close();
    (el("edit-dialog") as HTMLDialogElement).close();
    if (!el("game").hidden) await exit();
    el("room-actions").hidden = true;
    browse(message);
  }

  function connect(request: RoomRequest | { type: "lobby" }) {
    disconnect();
    if (request.type !== "lobby") {
      browsing = false;
      const restoring = request.type === "resume" || request.type === "rejoin";
      searching = request.type === "ranked";
      if (searching) panel("Ranked war", "Joining the queue…");
      else panel(restoring ? "Reconnecting" : "Opening room",
        restoring ? "Restoring your seat. The server clock continues." : "Connecting to the war room…");
    }
    const address = new URL("/api/room", location.href);
    address.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    const ws = socket = new WebSocket(address);
    ws.onopen = () => {
      if (ws === socket) send(account ? { ...request, sessionId: account.sessionId } : request);
    };
    ws.onmessage = event => {
      if (ws !== socket) return;
      retryDelay = 1000;
      const message: RoomMessage = JSON.parse(event.data);
      switch (message.type) {
        case "queued": {
          const { rank, settings: s } = message;
          panel("Seeking an opponent…", "Your Elo · " + rank.rating + (rank.provisional ? " · Provisional" : ""));
          cancelButton.textContent = "Cancel search";
          el("ranked-search").hidden = false;
          el("ranked-rules").textContent = s.width + " × " + s.height + " · " + s.startingCoins.gold +
            " coins · " + s.deploySeconds + " s deployment · " + s.orderSeconds + " s orders";
          const start = performance.now();
          const updateTime = () => {
            const seconds = Math.floor((performance.now() - start) / 1000);
            el("queue-time").textContent = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
          };
          updateTime();
          queueClock = window.setInterval(updateTime, 1000);
          break;
        }
        case "cancelled":
          cancelSearch();
          break;
        case "lobby":
          ui.list(message.rooms, message.ownSeat);
          break;
        case "seat":
          endSearch();
          ticket = { code: message.code, token: message.token };
          sessionStorage.setItem(storageKey, JSON.stringify(ticket));
          break;
        case "room":
          dialog.close();
          info = message.info;
          side = message.side;
          el("lobby-error").textContent = "";
          if (info.status === "waiting") ui.waiting(info, side);
          else {
            el("lobby").hidden = true;
            ui.showGame(info, side);
          }
          break;
        case "state":
          if (!info) return;
          update(info.code + "-" + info.war, message.view, message.now, message.error);
          break;
        case "declined":
          el(el("game").hidden ? "lobby-error" : "alert").textContent = message.message;
          break;
        case "error":
        case "closed":
          void leave(message.message);
          break;
      }
    };
    ws.onclose = event => {
      if (socket !== ws) return;
      if (account && event.code === 4401) return account.expired();
      // A denied WebSocket upgrade has no readable HTTP response in the browser.
      if (account && event.code === 1006) void account.check();
      const delay = retryDelay;
      retryDelay = Math.min(delay * 2, 8000);
      if (browsing) {
        el("list-status").textContent = "Reconnecting…";
        retry = window.setTimeout(() => connect({ type: "lobby" }), Math.max(1500, delay));
      } else if (ticket) {
        panel("Reconnecting", "Restoring your seat. The server clock continues.");
        retry = window.setTimeout(resume, delay);
      } else void leave(searching ? "Search interrupted. Check for a seat before queuing again." :
        "Connection lost. Select a room to try again.");
    };
  }

  function resume() {
    const stored = sessionStorage.getItem(storageKey);
    if (!stored) return;
    ticket = JSON.parse(stored) as RoomTicket;
    connect({ type: "resume", ...ticket });
  }
  el("join-room").onclick = () => browsing ? setup(false) : browse();
  el("create-war").onclick = () => setup(true);
  if (account) {
    for (const id of ["ranked", "ranked-lobby"]) {
      el(id).hidden = false;
      el(id).onclick = () => connect({ type: "ranked" });
    }
  }

  function cancel() {
    if (searching) {
      // Wait for the server's answer. Pairing may already be in flight.
      if (send({ type: "cancelRanked" })) cancelButton.disabled = true;
      else cancelSearch();
    } else if (!form.hidden) dialog.close();
    else void leave();
  }
  cancelButton.onclick = cancel;
  dialog.oncancel = event => {
    event.preventDefault();
    if (!info) cancel();
  };
  window.addEventListener("pagehide", () => {
    if (searching) {
      dialog.close();
      browsing = !el("lobby").hidden;
    }
    disconnect();
  });
  window.addEventListener("pageshow", event => {
    if (!event.persisted) return;
    if (ticket) resume();
    else if (info) void leave();
    else if (browsing) browse();
  });
  // An invite selects a room for review. Only the tab's own credential
  // can reclaim a seat, and joining or watching remains an explicit choice.
  function openInvite() {
    const code = /^#room=([A-Z2-9]{6})$/i.exec(location.hash)?.[1];
    if (!code || info || !el("game").hidden || dialog.open) return;
    history.replaceState(null, "", location.pathname + location.search);
    browse("", code.toUpperCase());
  }
  window.addEventListener("hashchange", openInvite);
  if (sessionStorage.getItem(storageKey)) resume();
  else openInvite();

  return {
    host(settings: WarSettings, playerSide: Side) {
      const player = input("host-name");
      const name = input("war-name");
      player.readOnly = !!account;
      player.value = account?.name ?? input("player-name").value;
      name.value = player.value + "’s war";
      input("host-password").value = "";
      panel("Create war", "Invite another player to take the opposing crown.", true);
      name.select();
      form.onsubmit = event => {
        event.preventDefault();
        if (!player.value.trim()) return player.focus();
        if (!name.value.trim()) return name.focus();
        input("player-name").value = player.value.trim();
        if (!account) sessionStorage.setItem("crownfront.name", player.value.trim());
        connect({ type: "create", settings, playerSide, player: player.value.trim(), name: name.value.trim(),
          password: input("host-password").value });
        input("host-password").value = "";
      };
    },
    send(view: PlayerMatchView, command: Command) {
      if (!info || side === "spectator") return false;
      const { phaseId, sequence } = view;
      return send({ type: "command", war: info.war, command: { ...command, phaseId, sequence } });
    },
    concede() {
      if (info?.ranked) {
        if (confirm("Concede this ranked war? This counts as a loss.")) send({ type: "concede", war: info.war });
      } else if (confirm("Leave the room and concede this war?")) void leave();
    },
    leave,
    labelSeats() {
      if (info) ui.showGame(info, side);
    },
  };
}
