import { other, type Side } from "../shared/board.js";
import type { OwnSeat, RoomInfo, RoomRequest } from "../shared/protocol.js";
import { account } from "./access.js";
import type { WarSettings } from "../shared/settings.js";

const el = (id: string) => document.getElementById(id)!;
const input = (id: string) => el(id) as HTMLInputElement;
const button = (id: string) => el(id) as HTMLButtonElement;
const sideName = (side: Side) => side === "gold" ? "Gold" : "Red";
const clock = (seconds: number) => seconds ? seconds + " s" : "Unlimited";
const sides = ["gold", "red"] as const;
const profile = "crownfront.name";

function text(tag: string, value: string, style = "") {
  const node = document.createElement(tag);
  node.className = style;
  node.textContent = value;
  return node;
}

function describe(room?: RoomInfo) {
  const summary = el("war-summary");
  summary.replaceChildren();
  el("room-state").textContent = !room || room.status === "waiting" ? "War details" :
    room.status === "playing" ? "In battle" : "War ended";
  el("war-title").textContent = room?.name ?? "No war selected";
  if (!room) {
    summary.append(text("p", "Choose a war to see its settings or create one of your own."));
    return;
  }
  const s = room.settings;
  const players = text("div", "", "lineup");
  for (const side of sides) {
    const player = room.seats[side];
    const label = text("div", "", side);
    const detail = room.ranked ? " · " + room.ranked[side].rating + " Elo" : side === room.host ? " · Host" : "";
    label.append(text("small", sideName(side) + detail),
      text("span", player?.name ?? "Open seat"));
    players.append(label);
  }
  summary.append(players);
  const rows = [
    ["Field", s.width + " × " + s.height], ["Coast per side", s.coast ? String(s.coast) : "Last stand"],
    ["Obstacles", String(s.obstacles)], ["Starting coins", s.startingCoins], ["Coins per battle", s.income],
    ["Deployment", clock(s.deploySeconds)], ["King commands", clock(s.orderSeconds)],
    ["Action duration", s.actionMs + " ms"], ["Spectators", String(room.spectators)],
  ] as const;
  for (const [key, value] of rows) {
    const row = text("div", "", "rule-row");
    row.append(text("span", key));
    if (typeof value === "string") row.append(text("strong", value));
    else for (const side of sides) row.append(text("strong", sideName(side) + " " + value[side], side));
    summary.append(row);
  }
}

type Editor = (settings: WarSettings, save: (settings: WarSettings) => void) => void;

export function lobbyUI(connect: (request: RoomRequest) => void, send: (message: object) => void,
    leave: () => void, edit: Editor) {
  const player = input("player-name");
  player.readOnly = !!account;
  player.value = account?.name ?? (sessionStorage.getItem(profile) || "Guest " + Math.floor(1000 + Math.random() * 9000));
  const code = input("room-input");
  const password = input("room-password");
  let rooms: RoomInfo[] = [];
  let selected: RoomInfo | undefined;
  let ownSeat: OwnSeat | undefined;

  function select(room?: RoomInfo) {
    if (selected?.code !== room?.code) password.value = "";
    selected = room;
    describe(room);
    for (const row of el("wars").querySelectorAll("button")) {
      row.setAttribute("aria-pressed", String(room?.code === row.dataset.code));
    }
    el("admission").hidden = !room;
    if (!room) return;
    el("password-label").hidden = !room.locked;
    const free = other(room.host);
    const join = button("take-seat");
    join.disabled = !!ownSeat || !!room.seats[free] || !room.seats[room.host]?.online || room.status !== "waiting";
    join.textContent = ownSeat ? "Seated" : join.disabled ? "Full" : "Join " + sideName(free);
  }

  function list(next: RoomInfo[], seat?: OwnSeat) {
    ownSeat = seat;
    button("ranked-lobby").disabled = button("create-war").disabled = !!seat;
    const rejoin = button("rejoin-war");
    rejoin.hidden = !seat;
    if (seat) {
      rejoin.disabled = seat.online;
      rejoin.textContent = sideName(seat.side) + " · " + seat.code +
        (seat.online ? " · Playing in another window" : " · Rejoin war");
      rejoin.onclick = () => connect({ type: "rejoin", code: seat.code });
    }
    rooms = next;
    const matches = rooms.filter(r => r.code.includes(code.value.trim().toUpperCase()));
    const wars = el("wars");
    wars.replaceChildren();
    el("list-status").textContent = matches.length + (matches.length === 1 ? " war" : " wars") + " · Live";
    if (!matches.length) {
      wars.append(text("h2", code.value ? "No matching code" : "The field is quiet"),
        text("p", code.value ? "Check the room code and try again." : "Create a war to open the first room."));
    }
    for (const room of matches) {
      const row = document.createElement("button");
      row.className = "war-row";
      row.dataset.code = room.code;
      const heading = text("div", "", "war-name");
      const kind = account && !room.ranked ? " · Casual" : "";
      heading.append(text("strong", room.name), text("span", room.code + kind + (room.locked ? " · Password" : "")));
      const { width, height, orderSeconds } = room.settings;
      const vacant = !room.seats[other(room.host)] && room.seats[room.host]?.online;
      const status = room.status === "playing" ? "In battle" : room.status === "finished" ? "Ended"
        : vacant ? sideName(other(room.host)) + " free" : "Waiting";
      const detail = text("div", "", "war-meta");
      const names = room.ranked ? room.seats.gold!.name + " vs " + room.seats.red!.name : room.seats[room.host]!.name;
      detail.append(text("span", names + " · " + width + " × " + height +
        " · " + clock(orderSeconds)), text("span", status, vacant ? other(room.host) : ""));
      row.append(heading, detail);
      row.onclick = () => {
        el("lobby-error").textContent = "";
        select(room);
        if (matchMedia("(max-width: 880px)").matches) el("war-details").scrollIntoView({ block: "nearest" });
      };
      wars.append(row);
    }
    select(matches.find(r => r.code === selected?.code) ?? matches[0]);
  }

  function enter(type: "join" | "watch") {
    if (!selected || (type === "join" && ownSeat)) return;
    if (!player.value.trim()) return player.focus();
    if (!account) sessionStorage.setItem(profile, player.value.trim());
    connect({ type, code: selected.code, player: player.value.trim(), password: selected.locked ? password.value : "" });
  }
  button("take-seat").onclick = () => enter("join");
  button("watch-room").onclick = () => enter("watch");
  password.onkeydown = event => {
    if (event.key === "Enter") enter(button("take-seat").disabled ? "watch" : "join");
  };
  code.oninput = () => list(rooms, ownSeat);
  password.oninput = () => { el("lobby-error").textContent = ""; };
  if (!account) player.onchange = () => sessionStorage.setItem(profile, player.value.trim());

  function show(waiting: boolean) {
    el("setup").hidden = true;
    el("lobby").hidden = false;
    el("join-room").hidden = waiting;
    el("join-label").textContent = "Practice";
    el("create-war").hidden = el("browse").hidden = waiting;
    el("ranked-lobby").hidden = !account || waiting;
    el("waiting").hidden = !waiting;
    el("edit-rules").hidden = el("admission").hidden = true;
  }

  function browse(invite = "") {
    show(false);
    code.value = invite;
    password.value = "";
    selected = undefined;
    el("lobby-title").textContent = "War lobby";
    list([]);
    el("list-status").textContent = "Connecting…";
    window.scrollTo(0, 0);
  }

  function waiting(info: RoomInfo, side: Side | "spectator") {
    show(true);
    describe(info);
    const host = side === info.host;
    const watching = side === "spectator";
    const guest = info.seats[other(info.host)];
    const online = !!guest?.online && !!info.seats[info.host]?.online;
    el("lobby-title").textContent = "Waiting room";
    el("room-code").textContent = info.code;
    // Share just the lobby code. Selecting the link works on plain HTTP
    // even when the browser does not expose the clipboard API.
    el("invite").hidden = location.hostname === "127.0.0.1" || location.hostname === "localhost";
    const link = input("room-link");
    link.value = location.origin + "/#room=" + info.code;
    link.onclick = () => link.select();
    el("armies").replaceChildren();
    for (const team of sides) {
      const seat = info.seats[team];
      const row = text("div", "", "army " + team);
      const flag = text("div", "");
      flag.append(text("small", sideName(team) + (team === side ? " · You" : "")),
        text("strong", seat?.name ?? "Open seat"));
      const status = !seat ? "Waiting" : !seat.online ? "Offline" : team === info.host ? "Host" : info.ready ? "Ready" : "Guest";
      row.append(flag, text("span", status));
      el("armies").append(row);
    }
    el("waiting-hint").textContent = watching ? "Watching · The board opens when the host starts the war."
      : !guest ? "Share the room code or have a friend join from the lobby."
      : !online ? "Waiting for the other player to reconnect."
      : info.ready ? (host ? "Both armies can now take the field." : "Waiting for the host to start.")
      : host ? "Waiting for your guest to mark ready." : "Review the settings, then mark yourself ready.";
    const ready = button("ready-room");
    ready.hidden = watching;
    ready.disabled = !online || (host && !info.ready);
    ready.textContent = host ? "Start war" : info.ready ? "Cancel ready" : "Ready";
    ready.onclick = () => send({ type: host ? "start" : "ready", ready: !info.ready, revision: info.revision });
    button("leave-waiting").textContent = host ? "Close room" : "Return to lobby";
    button("leave-waiting").onclick = leave;
    button("edit-rules").hidden = !host;
    button("edit-rules").onclick = () => edit(info.settings, settings =>
      send({ type: "settings", settings, revision: info.revision }));
    button("copy-code").onclick = async () => {
      try {
        await navigator.clipboard.writeText(info.code);
        el("copy-code").textContent = "Copied";
        setTimeout(() => { el("copy-code").textContent = "Copy code"; }, 1500);
      } catch { el("lobby-error").textContent = "Select the code to copy it."; }
    };
  }

  function showGame(info: RoomInfo, side: Side | "spectator") {
    const watching = side === "spectator";
    const peer = watching ? undefined : info.seats[other(side)];
    const mode = info.ranked ? "Ranked " : "Room ";
    el("room-status").textContent = (watching ? "Watching " : "") + mode + info.code + " · " + info.spectators +
      (info.spectators === 1 ? " spectator" : " spectators") + (peer && !peer.online ? " · Opponent offline" : "");
    for (const team of sides) {
      el(team + "-seat").textContent = team === side ? "You" : info.seats[team]!.name;
    }
    const actions = el("room-actions");
    actions.hidden = false;
    actions.replaceChildren();
    if (info.ranked) {
      if (!watching) el("reset-label").textContent = info.status === "finished" ? "Leave room" : "Concede";
      const ratings = text("div", "", "elo");
      const changes = info.ratingChanges;
      const ranks = changes ?? info.ranked;
      ratings.append(text("small", changes ? "Elo change" : info.status === "finished" ? "Elo unchanged · Result unavailable" : "Ranked · Elo"));
      for (const team of sides) {
        const { rating, provisional } = ranks[team];
        const row = text("div", "", "row " + team);
        const delta = changes ? rating - changes[team].before : 0;
        const value = changes ? changes[team].before + " → " + rating + " (" + (delta > 0 ? "+" : "") + delta + ")" : String(rating);
        row.append(text("span", team === side ? "You" : info.seats[team]!.name),
          text("strong", value + (provisional ? "*" : "")));
        ratings.append(row);
      }
      if (ranks.gold.provisional || ranks.red.provisional) ratings.append(text("small", "* Provisional"));
      actions.append(ratings);
    }
    function action(label: string, callback: () => void) {
      const b = text("button", label, "secondary");
      b.onclick = callback;
      actions.append(b);
    }
    if (info.status === "finished") {
      if (!info.ranked && !watching && peer?.online) {
        const voted = info.seats[side]!.rematch;
        if (peer.rematch || voted) actions.append(text("p", voted ? "Waiting for your opponent." : "Your opponent requests a rematch."));
        action(voted ? "Cancel rematch" : "Rematch · Swap sides",
          () => send({ type: "rematch", vote: !voted, war: info.war }));
      }
      action("Return to lobby", leave);
    } else if (peer && !peer.online) {
      if (peer.expired) action("Claim victory", () => send({ type: "claim", war: info.war }));
      else actions.append(text("p", "Your opponent has 60 seconds to reconnect. Timed play continues."));
    }
  }

  return { browse, list, waiting, showGame };
}
