import { at, atSea, COAST, friendlyHalf, HEIGHT, king, legal, ROLES, same, square, WIDTH } from "../shared/board.js";
import type { Cell, Order, Role } from "../shared/board.js";
import type { Command, View, VisibleUnit } from "../shared/protocol.js";
import { WINDOW_MS } from "../shared/protocol.js";
import { kingOrder } from "./commands.js";
import { afterEvent, animateEvent, describe, eventDuration, title } from "./playback.js";
import { BattleSounds } from "./audio.js";

const lore: Record<Role, string> = {
  king: "The little dent above the left ear is older than either kingdom. Each new sovereign promises to have it hammered out.",
  knight: "A strip of blue cloth hangs beneath every saddle, cut from the sail of the first ship to find this shore.",
  archer: "The yews of the western abbey have a name for every wind. The children there learn them before they learn their letters.",
  healer: "Look closely at the silver leaves on their collars. Each bears the name of a village that has vanished from the maps.",
  sorcerer: "At the college on the headland, the bells sometimes ring thirteen times at noon. Nobody agrees on which bell rang twice.",
};
const debug = new URLSearchParams(location.search).get("debug") === "1";
const el = (id: string) => document.getElementById(id)!;
const icon = (name: string) => '<svg aria-hidden="true"><use href="/icons.svg#' + name + '"/></svg>';
const pad = (n: number) => String(n).padStart(2, "0");
const board = el("board");
const clock = el("clock");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const held = new Set<string>();
const guide = el("guide") as HTMLDialogElement;

const button = (id: string) => el(id) as HTMLButtonElement;
const withdraw = button("withdraw");
const sounds = new BattleSounds();
let view: View;
let draft: VisibleUnit[] = [];
let replayStart: VisibleUnit[] | null = null;
let playing = false;
let focusId = "";
let timed = false;
let busy = false;
let deadline: number | null = null;
let pendingOrder: Order | null = null;

function soundControl() {
  const control = button("sound");
  control.innerHTML = icon(sounds.enabled ? "sound" : "muted") + "<span>Sound " + (sounds.enabled ? "on" : "off") + "</span>";
  control.setAttribute("aria-pressed", String(sounds.enabled));
  control.title = sounds.enabled ? "Mute sound effects" : "Enable sound effects";
}

button("sound").onclick = () => {
  sounds.enabled = !sounds.enabled;
  if (sounds.enabled) sounds.unlock();
  else sounds.stop();
  soundControl();
};

function scenery() {
  // Fixed landscape seed keeps the presentation independent of the game.
  let seed = 19;
  const rand = () => (seed = seed * 16807 % 2147483647) / 2147483647;
  let svg = "";
  for (const [i, color] of ["#64806d23", "#233f39", "#1b3531", "#102928", "#0a2021", "#081b1c"].entries()) {
    let d = "M-10 910";
    for (let x = -10; x < 1630; x += 15) {
      const y = 345 + i * 101 + Math.sin(x / 124 + i) * 75 - Math.abs(x - 800) / 5;
      d += "L" + x + " " + Math.round(y - rand() * 35);
      if (i < 2) continue;
      const h = Math.round(10 + rand() * (i * i * 9));
      for (let t = 0; t < 4; t++) {
        const w = Math.round(h * (0.08 + 0.035 * t));
        const tip = Math.round(y - h + t * h * 0.19);
        const base = tip + Math.round(h * 0.55);
        svg += `<path fill="${color}" d="M${x} ${tip}L${x-w} ${base}H${x+w}Z"/>`;
      }
    }
    svg += '<path fill="' + color + '" d="' + d + 'L1620 910Z"/>';
  }
  el("scenery").innerHTML = svg;
}

// Only deployment and untimed orders use a movable keyboard focus on the grid.
let cursorIndex = WIDTH * 3 + 1;
let navigating = false;
const cells = Array.from({ length: WIDTH * HEIGHT }, (_, i) => {
  const cell = { x: i % WIDTH, y: Math.floor(i / WIDTH) };
  const button = document.createElement("button");
  button.tabIndex = -1;
  button.onclick = () => choose(cell);
  button.onfocus = () => {
    if (!navigating) return;
    cells[cursorIndex]!.button.tabIndex = -1;
    cursorIndex = i;
    button.tabIndex = 0;
  };
  button.onkeydown = e => {
    if (!navigating) {
      if (e.key.startsWith("Arrow") || e.key === "Enter" || e.key === " ") e.preventDefault();
      return;
    }
    let next = i;
    if (e.key === "ArrowUp") next -= WIDTH;
    else if (e.key === "ArrowDown") next += WIDTH;
    else if (e.key === "ArrowRight" && cell.x < WIDTH - 1) next++;
    else if (e.key === "ArrowLeft" && cell.x > 0) next--;
    else if (e.key === "ArrowLeft" && !withdraw.hidden && button.classList.contains("selected")) {
      e.preventDefault();
      withdraw.focus();
      return;
    }
    else return;
    e.preventDefault();
    cells[next]?.button.focus();
  };
  board.append(button);
  return { cell, button };
});

withdraw.onkeydown = e => {
  if (!navigating || e.key !== "ArrowRight") return;
  e.preventDefault();
  board.querySelector<HTMLButtonElement>(".selected")?.focus();
};
withdraw.onclick = () => void send({ type: "order", order: "withdraw" });

// Capture before the board's focus navigation. Timed orders need no click or Enter.
document.addEventListener("keydown", e => {
  if (guide.open || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (playing || view?.awaitingPlayback) {
    if (e.key.startsWith("Arrow") && (e.target === document.body || e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
    }
    return;
  }
  if (deadline === null) return;
  if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input, textarea, select"))) return;
  // Space on a focused toolbar button should still activate that button.
  if (e.key === " " && e.target instanceof HTMLButtonElement && !board.contains(e.target)) return;
  const k = king(draft, "gold");
  if (!k) return;
  const order = kingOrder(k, e.key, e.code, held);
  if (!order) return;
  e.preventDefault();
  e.stopPropagation();
  board.classList.add("keyboard-order");
  if (e.target instanceof HTMLButtonElement && (board.contains(e.target) || e.target === withdraw)) e.target.blur();
  if (e.repeat || performance.now() >= deadline) return;
  if (e.key.startsWith("Arrow") && !e.code.startsWith("Numpad")) held.add(e.key);
  if (legal(draft, "gold", order)) void send({ type: "order", order });
}, true);
document.addEventListener("keyup", e => held.delete(e.key));
window.addEventListener("blur", () => held.clear());
board.onpointermove = board.onpointerdown = () => board.classList.remove("keyboard-order");

function choose(cell: Cell) {
  if (!view || (busy && deadline === null) || playing || view.battle.result) return;
  const actor = draft.find(u => u.id === focusId);
  const other = at(draft, cell);
  if (view.deploying) {
    if (!friendlyHalf(cell, "gold") || other?.side === "red") return;
    if (actor && !same(actor, cell) && actor.source !== "survivor" && other?.source !== "survivor") {
      if (other) {
        other.x = actor.x;
        other.y = actor.y;
      }
      Object.assign(actor, cell);
      focusId = "";
    } else {
      focusId = other?.id === focusId ? "" : other?.id ?? "";
    }
    render();
  } else if (legal(draft, "gold", cell)) {
    void send({ type: "order", order: cell });
  }
}

function drawBoard() {
  const { deploying, battle, queued } = view;
  navigating = !playing && !battle.result && !view.awaitingPlayback && view.remaining === null;
  cells[cursorIndex]!.button.tabIndex = navigating ? 0 : -1;
  if (navigating) board.classList.remove("keyboard-order");
  board.setAttribute("aria-label", playing || battle.result ? "Board" : deadline === null
    ? "Board. Use the arrow keys to navigate and Enter to select."
    : "Board. Arrows or the number pad queue an order immediately. Press 5 to hold.");
  const commander = !deploying && !playing && !battle.result ? king(draft, "gold") : undefined;
  const selected = deploying ? focusId : commander?.id;
  withdraw.hidden = !commander || !legal(draft, "gold", "withdraw");
  if (commander && !withdraw.hidden) {
    const sea = atSea(battle.front, "gold");
    withdraw.hidden = false;
    withdraw.style.top = (commander.y + .5) * 100 / HEIGHT + "%";
    withdraw.classList.toggle("danger", sea);
    withdraw.classList.toggle("queued", queued === "withdraw");
    withdraw.title = sea ? "Retreat into the sea · Lose war" : "Withdraw to reserve";
    withdraw.setAttribute("aria-label", withdraw.title);
  }
  for (const { cell, button } of cells) {
    const u = at(draft, cell);
    const active = !playing && !battle.result && u && selected === u.id;
    const choice = !playing && !deploying && !battle.result && legal(draft, "gold", cell);
    button.className = ["cell", (cell.x + cell.y) % 2 ? "dark" : "",
      deploying && cell.x >= WIDTH / 2 ? "enemyHalf" : "",
      active ? "selected" : choice ? u ? "attack" : "choice" : "",
      !playing && queued && queued !== "withdraw" && same(queued, cell) ? "queued" : ""].join(" ");
    const info = u ? " · " + u.side + " " + u.role + (deploying ? " · " + u.source : "") : "";
    button.title = square(cell) + info + (choice ? active ? " · Hold" : u ? " · Strike" : " · Step" : "");
    button.setAttribute("aria-label", button.title);
  }
  for (const piece of el("pieces").querySelectorAll(".piece")) {
    if (!draft.some(u => "piece-" + u.id === piece.id)) piece.remove();
  }
  for (const u of draft) {
    const id = "piece-" + u.id;
    const piece = el(id) ?? document.createElement("div");
    piece.id = id;
    // Replacing the external SVG on every step can leave blank tokens mid-turn.
    if (!piece.classList.contains(u.role)) {
      piece.className = "piece " + u.role;
      piece.innerHTML = '<div class="token ' + u.side + '">' + icon(u.role) + "</div>";
    }
    piece.style.left = u.x * 100 / WIDTH + "%";
    piece.style.top = u.y * 100 / HEIGHT + "%";
    const badge = u.id === commander?.id ? '<span class="hold">Hold</span>'
      : deploying && u.side === "gold" && u.source !== "recruit"
      ? '<span class="badge">' + (u.source === "reserve" ? "R" : "◆") + "</span>" : "";
    piece.querySelector("span")?.remove();
    if (badge) piece.insertAdjacentHTML("beforeend", badge);
    if (!piece.isConnected) el("pieces").append(piece);
  }
}
function actionButton(text: string, fn: () => void, primary = true) {
  const b = document.createElement("button");
  b.className = primary ? "primary" : "secondary";
  b.innerHTML = text;
  b.onclick = fn;
  el("actions").append(b);
}


function describeUnit(u: VisibleUnit) {
  el("details").innerHTML = `<div class="row">${icon(u.role)}<strong>${title(u.role)} · ${square(u)}</strong>
    <span>${title(u.source)}</span></div><p>${lore[u.role]}</p>`;
}

function deployment() {
  el("phase").textContent = "Deploy your army";
  const selected = draft.find(u => u.id === focusId);
  el("hint").textContent = selected?.source === "survivor"
    ? "This survivor holds the same ground. Select another piece to deploy it."
    : selected ? "Choose a free square on your half or swap with another movable piece."
    : view.battle.round > 1 ? "Survivors (◆) hold their ground. Place returning reserves (R) and new recruits."
    : "Select a gold piece to move it. Select a follower to change its role.";
  if (selected) {
    describeUnit(selected);
    if (selected.role !== "king" && selected.source === "recruit") {
      const choices = document.createElement("div");
      choices.className = "choices";
      for (const role of ROLES) {
        if (role === "king") continue;
        const b = document.createElement("button");
        b.textContent = title(role);
        b.className = role === selected.role ? "current" : "";
        b.disabled = role === "healer" && draft.some(u => u.side === "gold" && u.role === "healer" && u !== selected);
        b.onclick = () => {
          if (busy) return;
          selected.role = role;
          delete selected.debug;
          render();
        };
        choices.append(b);
      }
      el("details").append(choices);
    }
  } else {
    el("details").innerHTML = "<p>Slay the Red king or drive him into the sea. The coast lies " + COAST + " squares from the starting line.</p>";
  }
  el("actions").innerHTML = '<label><input type="checkbox" id="timed">Five-second turns</label>';
  const timedOption = el("timed") as HTMLInputElement;
  timedOption.checked = timed;
  timedOption.onchange = () => { timed = timedOption.checked; };
  actionButton(icon("swords") + " Begin battle", () => {
    sounds.unlock();
    soundControl();
    const army = draft.filter(u => u.side === "gold").map(({ id, x, y, role }) => ({ id, x, y, role }));
    void send({ type: "deploy", army, timed });
  });
}

function orderLabel(order: Order | null) {
  if (order === "withdraw") return atSea(view.battle.front, "gold") ? "Surrender" : "Withdraw";
  const k = king(draft, "gold")!;
  if (!order || same(k, order)) return "Hold";
  return (at(draft, order) ? "Strike " : "Step to ") + square(order);
}

function report(heading: string, lines: string[]) {
  const list = document.createElement("ol");
  list.tabIndex = 0;
  for (const text of lines) {
    const entry = document.createElement("li");
    entry.textContent = text;
    list.append(entry);
  }
  el("details").innerHTML = '<div class="eyebrow">' + heading + "</div>";
  el("details").append(list);
  if (playing) list.scrollTop = list.scrollHeight;
}

function battlePanel() {
  const { battle, remaining } = view;
  const { result } = battle;
  const k = king(draft, "gold");
  if (result) {
    const who = title(result.winner);
    el("phase").textContent = who + " wins the " + (result.final ? "war" : "battle");
    const loser = result.winner === "gold" ? "The Red king" : "Your king";
    el("hint").textContent = {
      regicide: loser + " fell. The war is over.",
      sea: loser + " went into the sea. There was no land left to retreat to.",
      withdrawal: loser + " withdrew to the reserve." +
        (Math.abs(battle.front) === COAST ? " The coast is here. The next retreat into the sea loses the war." : ""),
    }[result.reason];
    actionButton(result.final ? "New war" : "Deploy next battle", () => void send(result.final ? "new" : { type: "next" }));
  } else if (k) {
    el("phase").textContent = "Command your king";
    const lead = title(battle.first) + " acts first. ";
    const controls = remaining === null ? "Tap a marked square to step or strike, or your king to hold."
      : "Each light lasts one second. Use arrows, the number pad or a marked square. Press 5 or tap your king to hold.";
    el("hint").textContent = lead + controls +
      (atSea(battle.front, "gold") ? " The sea is behind you. Retreating loses the war."
        : !withdraw.hidden ? " Use the left arrow to withdraw to reserve." : "");
  }
  if (battle.events.length) report("Turn " + pad(battle.turn - 1) + " report", battle.events.map(describe));
  else if (k) describeUnit(k);
}

function render() {
  const { front, round, turn, result, reserve } = view.battle;
  el("front").textContent = front ? `Front · ${front > 0 ? "Gold" : "Red"} +${Math.abs(front)} / ${COAST}` : "Front · Even";
  el("meter").innerHTML = '<i class="loss"></i><b></b><i class="gain"></i>';
  el("meter").style.setProperty("--loss", Math.max(0, -front) / COAST * 100 + "%");
  el("meter").style.setProperty("--gain", Math.max(0, front) / COAST * 100 + "%");
  el("round").textContent = "Battle " + pad(round);
  const order = view.remaining === null ? "" : " · " + orderLabel(view.queued);
  el("turn").textContent = view.deploying ? "Practice" : "Turn " + pad(result ? turn - 1 : turn) + order;
  button("undo").disabled = !view.canRewind;
  button("replay").disabled = !replayStart || view.remaining !== null;
  button("reset").disabled = false;
  el("reserve").hidden = reserve.length === 0;
  el("reserve").innerHTML = '<span>Reserve</span>' + reserve.map(u =>
    '<span class="' + u.side + '">' + icon(u.role) + title(u.side) + " " + u.role + "</span>").join("");
  el("actions").replaceChildren();
  el("details").replaceChildren();
  drawBoard();
  if (view.deploying) deployment();
  else battlePanel();
  el("debug").hidden = !debug;
  if (debug) {
    el("debug").textContent = "Developer · HP / max · L C F E\n" + draft.map(u => {
      const values = u.debug;
      return square(u) + "  " + (values ? values.hp.map((v, i) => v + "/" + values.max[i]).join("  ") : "pending");
    }).join("\n");
  }
}

async function playback(start: VisibleUnit[], events: View["battle"]["events"], replay: boolean) {
  const controller = new AbortController();
  playing = true;
  document.body.classList.add("playing");
  draft = start;
  button("undo").disabled = button("replay").disabled = button("reset").disabled = true;
  el("debug").hidden = true;
  el("actions").replaceChildren();
  actionButton("Skip playback", () => {
    controller.abort();
    sounds.stop();
  }, false);
  el("phase").textContent = replay ? "Turn replay" : "Battle in motion";
  el("turn").textContent = "Turn " + pad(view.battle.turn - 1);
  const lines: string[] = [];
  drawBoard();
  try {
    for (const event of events) {
      if (controller.signal.aborted) break;
      lines.push(describe(event));
      el("hint").textContent = lines.at(-1)!;
      report("Action " + lines.length + " of " + events.length, lines);
      const duration = eventDuration(event, replay);
      sounds.play(event, duration);
      await animateEvent(event, controller.signal, duration);
      draft = afterEvent(draft, event);
      drawBoard();
    }
  } finally {
    playing = false;
    document.body.classList.remove("playing");
    draft = structuredClone(view.battle.units);
  }
}

async function send(command: Command | "new" | "refresh") {
  if (playing) return;
  const isOrder = typeof command === "object" && command.type === "order";
  if (isOrder && deadline !== null && performance.now() >= deadline) return;
  if (busy) {
    // A second direction can arrive before the first order is acknowledged.
    if (isOrder && deadline !== null) pendingOrder = command.order;
    return;
  }
  const previous = view;
  busy = true;
  el("alert").textContent = "";
  try {
    const url = "/api/practice" + (command === "new" ? (debug ? "?debug=1" : "") : "/" + view.id);
    const response = await fetch(url, command === "refresh" ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command === "new" ? {} : { version: view.version, ...command }),
    });
    if (response.status === 404) throw new Error("This practice session expired. Start a new war.");
    if (!response.ok && response.status !== 409) throw new Error("Order declined. Try again.");
    view = await response.json() as View;
    deadline = view.remaining === null ? null : performance.now() + view.remaining;
    updateClock();
    focusId = "";
    if (previous?.id === view.id && previous.battle.round === view.battle.round &&
        previous.battle.turn + 1 === view.battle.turn) {
      replayStart = previous.battle.units;
      await playback(replayStart, view.battle.events, false);
    } else if (command === "new" || (typeof command === "object" && ["rewind", "next", "deploy"].includes(command.type))) {
      replayStart = null;
    }
    if (view.awaitingPlayback) {
      busy = false;
      await send({ type: "ready" });
      return;
    }
    draft = structuredClone(view.battle.units);
    render();
    if (response.status === 409) el("alert").textContent = "That turn has already closed.";
  } catch (error) {
    deadline = null;
    updateClock();
    button("reset").disabled = false;
    el("alert").textContent = error instanceof TypeError ? "Can't reach the local server. Check the terminal and reload."
      : error instanceof Error ? error.message : "Please reload.";
  } finally {
    busy = false;
    const next = pendingOrder;
    pendingOrder = null;
    if (isOrder && next && deadline !== null && view.battle.turn === previous.battle.turn) {
      void send({ type: "order", order: next });
    }
  }
}

function updateClock() {
  clock.hidden = deadline === null;
  if (deadline === null) {
    held.clear();
    return;
  }
  const left = Math.max(0, deadline - performance.now());
  const seconds = Math.ceil(left / 1000);
  const shown = reducedMotion.matches ? seconds * 1000 : left;
  clock.style.setProperty("--left", shown / WINDOW_MS * 100 + "%");
  if (clock.dataset.seconds !== String(seconds)) {
    clock.dataset.seconds = String(seconds);
    clock.setAttribute("aria-valuenow", String(seconds));
    clock.setAttribute("aria-valuetext", seconds + (seconds === 1 ? " second left" : " seconds left"));
  }
  if (!left && !busy) void send("refresh");
}

setInterval(() => {
  if (deadline !== null) updateClock();
}, 50);

el("ranks").innerHTML = Array.from({ length: HEIGHT }, (_, i) => "<span>" + (i + 1) + "</span>").join("");
el("files").innerHTML = cells.slice(0, WIDTH).map(({ cell }) => "<span>" + square(cell)[0] + "</span>").join("");
el("roles").innerHTML = ROLES.map(r =>
  "<h3>" + icon(r) + title(r) + "</h3><p>" + lore[r] + "</p>").join("");
button("replay").onclick = async () => {
  if (!replayStart || busy || playing || view.remaining !== null) return;
  await playback(replayStart, view.battle.events, true);
  render();
};
el("undo").onclick = () => void send({ type: "rewind" });
el("reset").onclick = () => void send("new");
el("help").onclick = () => guide.showModal();
soundControl();
scenery();
void send("new");
