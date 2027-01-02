import {
  at, atSea, automaticKing, bouldersAfter, breaksStalemate, deploymentSpace, fallenAfter, FOLLOWER_COST, hasProgress, home, inDeploymentZone, inside, king, legal, other, owner,
  pillarsAfter, recruitCount, RECRUITS, ROLES, same, square, steps
} from "../shared/board.js";
import type { Cell, Order, Side } from "../shared/board.js";
import type { Replay } from "../shared/replay.js";
import type { Command, PlayerMatchView, PracticeOptions, PublicMatchView, View, VisibleUnit } from "../shared/protocol.js";
import { fieldCells, stalemateLimit } from "../shared/settings.js";
import type { WarSettings } from "../shared/settings.js";
import { setupForm } from "./setup.js";
import { setupRooms } from "./room.js";
import { requestReplay, setupReplayFiles } from "./replay-files.js";
import { openViewer } from "./viewer.js";
import { dropAt, KingKeys, placementAt, ReserveSelection, sameOrder } from "./commands.js";
import { afterEvent, animateEvent, describe, eventDuration, PlaybackGate, title } from "./playback.js";
import { BattleSounds } from "./audio.js";
import { lore } from "./lore.js";
import { gameRequest } from "./access.js";

const debug = new URLSearchParams(location.search).get("debug") === "1";
const el = (id: string) => document.getElementById(id)!;
const icon = (name: string) => '<svg aria-hidden="true"><use href="/icons.svg#' + name + '"/></svg>';
const pad = (n: number) => String(n).padStart(2, "0");
const board = el("board");
const clock = el("clock");
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
const guide = el("guide") as HTMLDialogElement;

const button = (id: string) => el(id) as HTMLButtonElement;
const withdraw = button("withdraw");
const sounds = new BattleSounds();
type RoomView = (PlayerMatchView | (PublicMatchView & { watching: true; playerSide: "gold"; locked: true; queued: null }))
  & Pick<View, "id" | "deploying" | "remaining" | "placementRemaining">;
let view: View | RoomView;
let closeViewer: (() => void) | undefined;
let livePlayback: AbortController | undefined;
function acceptingInput() {
  return !("phase" in view) || (!view.locked && (view.phase === "deployment" || view.phase === "orders"));
}
let draft: VisibleUnit[] = [];
let fallen: Cell[] = [];
let pillars: Cell[] = [];
let boulders: Cell[] = [];
let replayStart: View["battle"] | null = null;
let playing = false;
const selection = new ReserveSelection();
let placementDeadline: number | null = null;
let busy = false;
let deadline: number | null = null;
type OrderCommand = Extract<Command, { type: "order" }>;
let sendingOrder: OrderCommand | null = null;
let pendingOrder: OrderCommand | null = null;
let automaticAt: number | null = null;
let automaticPaused = false;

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
        svg += `<path fill="${color}" d="M${x} ${tip}L${x - w} ${base}H${x + w}Z"/>`;
      }
    }
    svg += '<path fill="' + color + '" d="' + d + 'L1620 910Z"/>';
  }
  el("scenery").innerHTML = svg;
}

// Only deployment uses a movable keyboard focus on the grid.
let cursorIndex = 0;
let cells: { cell: Cell; button: HTMLButtonElement }[] = [];
let navigating = false;
// Use the same SVG as the actual token. The cursor never intercepts a click.
const placementCursor = document.createElement("span");
placementCursor.setAttribute("aria-hidden", "true");
function pointAt(cell: HTMLButtonElement, x = "50%", y = "50%") {
  if (placementCursor.parentElement !== cell) cell.append(placementCursor);
  placementCursor.style.left = x;
  placementCursor.style.top = y;
}

function buildField({ width, height, orderSeconds }: WarSettings, side: Side = view.playerSide) {
  const field = el("game");
  field.dataset.side = side;
  placementCursor.className = "token " + side + " placement-cursor";
  field.style.setProperty("--columns", String(width));
  field.style.setProperty("--rows", String(height));
  el("paths").setAttribute("viewBox", "0 0 " + width * 100 + " " + height * 100);
  el("pieces").replaceChildren();
  board.replaceChildren();
  cursorIndex = width * Math.floor((height - 1) / 2) + (side === "gold" ? 1 : width - 2);
  cells = fieldCells({ width, height }).map((cell, i) => {
    const button = document.createElement("button");
    button.tabIndex = -1;
    button.onpointerdown = event => {
      if (!event.isPrimary || event.button !== 0) return;
      suppressClick = false;
      if (busy || !view.deploying || !button.classList.contains("returnable")) return;
      const unit = at(draft, cell)!;
      button.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, unit, piece: el("piece-" + unit.id), x: event.clientX, y: event.clientY };
    };
    button.onclick = event => {
      if (!suppressClick || event.detail === 0) choose(cell);
    };
    button.onfocus = () => {
      if (!navigating) return;
      cells[cursorIndex]!.button.tabIndex = -1;
      cursorIndex = i;
      button.tabIndex = 0;
      if (button.matches(":focus-visible")) pointAt(button);
    };
    button.onkeydown = e => {
      if (!navigating) {
        if (e.key.startsWith("Arrow") || e.key === "Enter" || e.key === " ") e.preventDefault();
        return;
      }
      let next = i;
      if (e.key === "ArrowUp") next -= width;
      else if (e.key === "ArrowDown") next += width;
      else if (e.key === "ArrowRight" && cell.x < width - 1) next++;
      else if (e.key === "ArrowLeft" && cell.x > 0) next--;
      else return;
      e.preventDefault();
      cells[next]?.button.focus();
    };
    board.append(button);
    return { cell, button };
  });
  el("ranks").innerHTML = Array.from({ length: height }, (_, i) => "<span>" + (i + 1) + "</span>").join("");
  el("files").innerHTML = cells.slice(0, width).map(({ cell }) => "<span>" + square(cell)[0] + "</span>").join("");
  clock.querySelector(".lights")!.innerHTML = "<i></i>".repeat(orderSeconds || 1);
  delete clock.dataset.seconds;
}

// A second tap or Enter can arrive before the first selection comes back.
function selectedOrder() {
  return pendingOrder?.order ?? sendingOrder?.order ?? view.queued;
}

function confirmOrder() {
  const k = king(view.battle.units, view.playerSide)!;
  void send({ type: "order", order: selectedOrder() ?? { x: k.x, y: k.y }, confirm: true });
}

function tapOrder(order: Order) {
  if (!legal(view.battle, view.playerSide, order)) return;
  if (sameOrder(selectedOrder(), order)) confirmOrder();
  else void send({ type: "order", order });
}

withdraw.onclick = () => {
  // Once withdrawal is selected, Space must still be able to change it to Hold.
  withdraw.blur();
  tapOrder("withdraw");
};

const keys = new KingKeys(order => {
  if (legal(view.battle, view.playerSide, order)) void send({ type: "order", order });
}, confirmOrder);

// Capture king commands even when focus is outside the board.
document.addEventListener("keydown", e => {
  if (closeViewer || el("game").hidden || document.querySelector("dialog[open]") || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (playing || (view && "awaitingPlayback" in view && view.awaitingPlayback)) {
    if (e.key.startsWith("Arrow") && (e.target === document.body || e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
    }
    return;
  }
  if (!view || !acceptingInput() || view.deploying || view.battle.result || (busy && !sendingOrder)) return;
  if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input, textarea, select"))) return;
  // Leave focused toolbar buttons and playback controls to the browser.
  if ((e.key === " " || e.key === "Enter") && e.target instanceof HTMLButtonElement && !board.contains(e.target)) {
    if (e.target === withdraw && e.repeat) e.preventDefault();
    return;
  }
  const k = king(draft, view.playerSide);
  if (!k || automaticKing(k) || !keys.keyDown(k, e, view.playerSide, view.battle.settings)) return;
  e.preventDefault();
  e.stopPropagation();
  board.classList.add("keyboard-order");
  if (e.target instanceof HTMLButtonElement) e.target.blur();
}, true);
document.addEventListener("keyup", e => keys.keyUp(e.key));

// Capture on the source button so a tap still clicks it. After moving
// past the threshold, even a cancelled drop must never bench the piece.
let drag: {
  id: number; unit: VisibleUnit; piece: HTMLElement; x: number; y: number;
  target?: HTMLButtonElement; swap?: HTMLElement;
} | undefined;
let suppressClick = false;

function cancelDrag() {
  if (!drag) return;
  suppressClick = true;
  drag.target?.classList.remove("drop-target", "drop-blocked");
  drag.swap?.style.removeProperty("translate");
  drag.piece.classList.remove("dragged");
  drag.piece.style.removeProperty("translate");
  board.classList.remove("dragging");
  drag = undefined;
}

function previewDrop(event: PointerEvent) {
  if (!drag || drag.id !== event.pointerId) return;
  const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
  if (!suppressClick && Math.hypot(dx, dy) < 5) return;
  suppressClick = true;
  placementCursor.remove();
  board.classList.add("dragging");
  drag.piece.classList.add("dragged");
  drag.piece.style.translate = dx + "px " + dy + "px";
  // Pointer capture keeps event.target on the origin, even outside the board.
  const hit = document.elementFromPoint(event.clientX, event.clientY);
  const target = cells.find(c => c.button === hit);
  drag.target?.classList.remove("drop-target", "drop-blocked");
  drag.swap?.style.removeProperty("translate");
  drag.swap = undefined;
  drag.target = target?.button;
  if (!target || same(drag.unit, target.cell)) return;
  const command = dropAt(view.battle, drag.unit, target.cell, view.playerSide);
  target.button.classList.add(command ? "drop-target" : "drop-blocked");
  // Show the exchange without covering the other follower or its number.
  const other = command && at(draft, target.cell);
  if (other) {
    drag.swap = el("piece-" + other.id);
    drag.swap.style.translate = (drag.unit.x - other.x) * 100 + "% " + (drag.unit.y - other.y) * 100 + "%";
  }
  return command;
}

board.onpointerup = event => {
  if (drag?.id !== event.pointerId) return;
  const command = previewDrop(event);
  if (!suppressClick) { drag = undefined; return; } // Let the normal click pick it up.
  cancelDrag();
  if (command && view.deploying && !busy) void send(command);
};
board.onpointercancel = board.onlostpointercapture = event => {
  if (drag?.id === event.pointerId) cancelDrag();
};
window.addEventListener("blur", () => { keys.clear(); cancelDrag(); });
board.onpointermove = board.onpointerdown = event => {
  board.classList.remove("keyboard-order");
  if (drag) { previewDrop(event); return; }
  if (!navigating || event.pointerType === "touch") return;
  if (event.target instanceof HTMLButtonElement) {
    pointAt(event.target, event.offsetX + "px", event.offsetY + "px");
  }
};
board.onpointerleave = () => placementCursor.remove();

function choose(cell: Cell) {
  if (!view || !acceptingInput() || (busy && !sendingOrder) || playing || view.battle.result) return;
  if (view.deploying) {
    const command = placementAt(view.battle, cell, selection.id, view.playerSide);
    if (command) return void send(command);
    const unit = at(draft, cell);
    if (unit?.side === view.playerSide && unit.source === "survivor") describeUnit(unit);
  } else tapOrder(cell);
}

function drawBoard(snapshot?: View["battle"]) {
  const { deploying, battle, queued } = snapshot ? { deploying: false, battle: snapshot, queued: null } : view;
  const { width, height } = battle.settings;
  const activeWindow = !snapshot && acceptingInput();
  navigating = deploying && activeWindow;
  cells[cursorIndex]!.button.tabIndex = navigating ? 0 : -1;
  if (navigating) board.classList.remove("keyboard-order");
  const royal = snapshot ? undefined : king(draft, view.playerSide);
  const commander = activeWindow && !deploying && !playing && !battle.result && royal && !automaticKing(royal) ? royal : undefined;
  board.setAttribute("aria-label", snapshot || playing || battle.result ? "Board" : deploying
    ? "Board. Use arrows to navigate and Enter to place a piece or return it to reserve."
    : commander ? "Board. Select with arrows or the number pad. Space or 5 selects Hold. Enter confirms." : "Board. Automatic turn.");
  const ready = deploying ? battle.reserve.find(u => u.id === selection.id) : undefined;
  if (ready && placementCursor.dataset.role !== ready.role) {
    placementCursor.dataset.role = ready.role;
    placementCursor.innerHTML = icon(ready.role);
  }
  if (!deploying) placementCursor.remove();
  withdraw.hidden = !commander || !legal(view.battle, view.playerSide, "withdraw");
  if (commander && !withdraw.hidden) {
    const sea = atSea(battle.front, view.playerSide, battle.settings);
    withdraw.hidden = false;
    withdraw.style.top = (commander.y + .5) * 100 / height + "%";
    withdraw.classList.toggle("danger", sea);
    withdraw.classList.toggle("queued", queued === "withdraw");
    withdraw.title = sea ? "Retreat into the sea · Lose war" : "Withdraw to reserve";
    withdraw.setAttribute("aria-label", withdraw.title);
  }
  const layer = el("pieces");
  for (const p of layer.querySelectorAll(".pillar")) p.remove();
  for (const p of pillars.filter(c => inside(c, battle.settings))) {
    const stone = document.createElement("div");
    stone.className = "pillar";
    stone.style.left = p.x * 100 / width + "%";
    stone.style.top = p.y * 100 / height + "%";
    stone.innerHTML = icon("pillar");
    layer.append(stone);
  }
  drawShadows(layer, width, height);
  const bodies = new Map<string, number>();
  for (const cell of fallen.filter(c => inside(c, battle.settings))) bodies.set(square(cell), (bodies.get(square(cell)) ?? 0) + 1);
  for (const marker of layer.querySelectorAll(".fallen")) {
    if (!bodies.has(marker.id.slice(7))) marker.remove();
  }
  for (const { cell, button } of cells) {
    const u = at(draft, cell);
    const location = square(cell);
    const count = bodies.get(location);
    if (count) {
      const id = "fallen-" + location;
      const marker = el(id) ?? document.createElement("div");
      marker.id = id;
      marker.className = "fallen" + (u ? " occupied" : "");
      marker.style.left = cell.x * 100 / width + "%";
      marker.style.top = cell.y * 100 / height + "%";
      if (!marker.isConnected) {
        marker.innerHTML = icon("fallen") + "<b></b>";
        layer.append(marker);
      }
      marker.querySelector("b")!.textContent = count > 1 ? String(count) : "";
    }
    const active = commander && u === commander;
    const pillar = at(pillars, cell);
    const placement = navigating ? placementAt(battle, cell, selection.id, view.playerSide) : undefined;
    const outsideZone = deploying && !("watching" in view) && !inDeploymentZone(battle, view.playerSide, cell);
    const choice = commander && legal(view.battle, view.playerSide, cell);
    const swap = choice && !active && u?.side === view.playerSide;
    button.className = ["cell", (cell.x + cell.y) % 2 ? "dark" : "",
      outsideZone ? "outside-zone" : "",
      pillar && !u ? "blocked" : placement?.to ? "available" : placement ? "returnable" : "",
      active ? "selected" : swap ? "swap" : choice ? u ? "attack" : "choice" : "",
      !playing && queued && queued !== "withdraw" && same(queued, cell) ? "queued" : ""].join(" ");
    const identity = u?.role === "king" && u.possessed ? owner(u) + " king fighting for " + u.side : u?.side + " " + u?.role;
    const info = (pillar ? " · Pillar" : "") + (u ? " · " + identity + (deploying ? " · " + u.source : "") : "");
    const label = location + info + (u?.asleep ? " · Asleep" : "") + (u?.possessed ? " · Possessed" : "") +
      (u?.activation ? " · " + title(view.playerSide) + " follower " + u.activation + " in activation order" : "") +
      (count ? " · " + count + " fallen" : "") +
      (outsideZone ? " · Outside deployment zone" : placement?.to === null ? " · Return to reserve" : "") +
      (choice ? active ? " · Hold" : swap ? " · Swap with king" : u ? " · Strike" : " · Step" : "");
    button.title = placement?.to ? "" : label;
    const shadow = at(boulders, cell) ? " · Centre of a shadow"
      : boulders.some(c => steps(c, cell) === 1) ? " · In shadow" : "";
    button.setAttribute("aria-label", label + shadow);
  }
  for (const piece of el("pieces").querySelectorAll(".piece")) {
    if (!draft.some(u => "piece-" + u.id === piece.id)) piece.remove();
  }
  for (const u of draft) {
    const id = "piece-" + u.id;
    const piece = el(id) ?? document.createElement("div");
    piece.id = id;
    // Replacing the external SVG on every step can leave blank tokens mid-turn.
    if (!piece.classList.contains(u.role) || !piece.firstElementChild?.classList.contains(u.side)) {
      piece.className = "piece " + u.role;
      piece.innerHTML = '<div class="token ' + u.side + '">' + icon(u.role) + "</div>";
      if (u.possessed) piece.insertAdjacentHTML("beforeend", '<i class="spirit">' + icon("ghost") + "</i>");
    }
    piece.style.left = u.x * 100 / width + "%";
    piece.style.top = u.y * 100 / height + "%";
    piece.classList.toggle("asleep", !!u.asleep);
    piece.classList.toggle("possessed", !!u.possessed);
    piece.classList.toggle("in-pillar", !!at(pillars, u));
    if (u.activation) piece.dataset.activation = String(u.activation);
    else delete piece.dataset.activation;
    const openingKing = battle.round === 1 && u.role === "king";
    const badge = u.id === commander?.id ? '<span class="hold">Hold</span>'
      : deploying && !openingKing && u.source !== "recruit"
        ? '<span class="badge">' + (u.source === "reserve" ? "R" : "◆") + "</span>" : "";
    piece.querySelector("span")?.remove();
    if (badge) piece.insertAdjacentHTML("beforeend", badge);
    if (!piece.isConnected) el("pieces").append(piece);
  }
}

// Keep shadows on the terrain layer, so a shift carries them with the land.
// A centre one file off the board can still threaten the outermost column.
function drawShadows(layer: HTMLElement, width: number, height: number) {
  for (const marker of layer.querySelectorAll(".landing")) marker.remove();
  const drawn = new Set<string>();
  for (const center of boulders) {
    if (center.x < -1 || center.x > width) continue;
    const key = center.x + "," + center.y;
    if (drawn.has(key)) continue;
    drawn.add(key);
    const marker = document.createElement("div");
    marker.className = "landing";
    marker.style.left = (center.x - 1) * 100 / width + "%";
    marker.style.top = (center.y - 1) * 100 / height + "%";
    layer.append(marker);
  }
}

function actionButton(text: string, fn: () => void, primary = true) {
  const b = document.createElement("button");
  b.className = primary ? "primary" : "secondary";
  b.innerHTML = text;
  b.onclick = fn;
  el("actions").append(b);
  return b;
}


function describeUnit(u: VisibleUnit) {
  el("details").innerHTML = `<div class="row">${icon(u.role)}<strong>${title(u.role)} · ${square(u)}</strong>
    <span>${title(u.source)}</span></div><p>${lore[u.role]}</p>`;
}

function drawReserve(snapshot?: View["battle"]) {
  const tray = el("reserve");
  const { battle, deploying } = snapshot ? { battle: snapshot, deploying: false } : view;
  tray.hidden = (deploying && "watching" in view) || (!deploying && !battle.reserve.length);
  tray.replaceChildren();
  for (const unit of battle.reserve) {
    if (deploying && unit.side !== view.playerSide) continue;
    const item = document.createElement(deploying && acceptingInput() ? "button" : "span");
    item.className = "reserve-unit " + unit.side;
    item.innerHTML = icon(unit.role);
    item.title = title(unit.side) + " " + title(unit.role);
    item.setAttribute("aria-label", item.title + " · Reserve position " + (tray.childElementCount + 1));
    if (deploying && acceptingInput()) {
      item.setAttribute("aria-pressed", String(unit.id === selection.id));
      item.onclick = event => {
        if (busy) return;
        selection.select(unit.id);
        render();
        if (event.detail === 0) cells[cursorIndex]!.button.focus();
      };
    } else {
      item.setAttribute("role", "img");
    }
    tray.append(item);
  }
  if (!tray.childElementCount) tray.innerHTML = "<em>Reserve empty</em>";
}

// Hover and keyboard focus can land on different recruits. Show only the latest one.
let activeTip: HTMLSpanElement | undefined;
for (const role of RECRUITS) {
  const tile = document.createElement("div");
  const tip = document.createElement("span");
  tip.id = "recruit-" + role;
  tip.setAttribute("role", "tooltip");
  tip.textContent = lore[role];
  tip.hidden = true;
  const offer = document.createElement("button");
  const count = recruitCount(role);
  offer.setAttribute("aria-label", "Buy " + title(role) + (count > 1 ? " ×" + count : ""));
  offer.setAttribute("aria-describedby", tip.id);
  offer.innerHTML = icon(role);
  tile.onpointerenter = offer.onfocus = () => {
    if (activeTip) activeTip.hidden = true;
    activeTip = tip;
    tip.hidden = false;
  };
  offer.onclick = async event => {
    tip.hidden = true;
    await send({ type: "buy", role });
    if (event.detail === 0 && view.deploying && selection.id) cells[cursorIndex]!.button.focus();
  };
  tile.append(tip, offer);
  el("offers").append(tile);
}

document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    cancelDrag();
    if (activeTip) activeTip.hidden = true;
  }
});

function deployment() {
  if ("watching" in view) {
    el("phase").textContent = "Armies deploying";
    el("hint").textContent = "Both formations are private until the battle begins.";
    return;
  }
  if (!acceptingInput()) {
    el("phase").textContent = "Army ready";
    el("hint").textContent = "Waiting for the other army. Both formations will be revealed together.";
    return;
  }
  el("phase").textContent = "Deploy your pieces";
  const { coins, reserve } = view.battle;
  const balance = coins[view.playerSide]!;
  const ready = reserve.find(u => u.id === selection.id);
  el("purse").innerHTML = icon("coin") + balance + (balance === 1 ? " coin" : " coins");
  for (const offer of el("offers").querySelectorAll("button")) offer.disabled = balance < FOLLOWER_COST;
  const { columns, levy } = view.battle.mobilization[view.playerSide];
  const start = view.playerSide === "gold" ? 0 : view.battle.settings.width - columns;
  const first = String.fromCharCode(65 + start);
  const zone = columns === 1 ? "column " + first : "columns " + first + "–" + String.fromCharCode(64 + start + columns);
  const full = deploymentSpace(view.battle, view.playerSide) === 0;
  const instruction = full && !king(draft, view.playerSide) ? "The last open square is reserved for your king."
    : full ? "Deployment zone full. Extra recruits stay in reserve."
      : ready ? "Deploy in " + zone + "."
        : balance >= FOLLOWER_COST ? "Recruit for " + zone + " or begin battle." : "Your reserve is empty.";
  const fixed = draft.some(u => u.side === view.playerSide && u.source === "survivor");
  const placed = draft.some(u => u.side === view.playerSide && u.source !== "survivor");
  el("hint").textContent = (levy ? "Homeland levy +" + levy + ". " : "") + instruction +
    (draft.some(u => u.activation) ? " Placement sets activation order." : "") +
    (placed ? " Drag to move or swap. Tap to return to reserve." : "") +
    (fixed ? " Survivors (◆) stay put." : "");
  actionButton(icon("swords") + ("phase" in view ? " Lock deployment" : " Begin battle"), () => {
    sounds.unlock();
    soundControl();
    void send({ type: "deploy" });
  });
  const note = king(draft, view.playerSide)
    ? "Unspent coins and reserves carry over."
    : "An unplaced king starts at the rear when battle begins.";
  el("actions").insertAdjacentHTML("beforeend", '<p class="muster-note">' + note + "</p>");
}

function orderLabel(order: Order | null) {
  if (order === "withdraw") return atSea(view.battle.front, view.playerSide, view.battle.settings) ? "Surrender" : "Withdraw";
  const k = king(draft, view.playerSide)!;
  if (!order || same(k, order)) return "Hold";
  const target = at(draft, order);
  return (!target ? "Step to " : target.side === k.side ? "Swap with " : "Strike ") + square(order);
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
  const k = king(draft, view.playerSide);
  if ("phase" in view && view.phase === "playback") {
    el("phase").textContent = "Turn resolved";
    el("hint").textContent = "The next phase starts when the shared playback clock ends.";
  } else if (result) {
    el("phase").textContent = result.winner === null ? "The war ends in a draw"
      : title(result.winner) + " wins the " + (result.final ? "war" : "battle");
    const loser = result.winner && ("watching" in view || result.winner === view.playerSide)
      ? "The " + title(other(result.winner)) + " king" : "Your king";
    el("hint").textContent = {
      draw: "Both kings were dead at the end of the turn.",
      stalemate: "Stalemate after " + battle.inactiveTurns + " consecutive turns without progress. " +
        (result.winner ? title(result.winner) + " held the territorial lead." : "The front was even."),
      regicide: loser + " was still fallen at the end of the turn.",
      forfeit: "Victory by forfeit.",
      capture: loser + " was led off the field by a Ghost. Victory by capture.",
      sea: loser + " went into the sea. There was no land left to retreat to.",
      withdrawal: loser + " withdrew to the reserve." +
        (Math.abs(battle.front) === battle.settings.coast ? " The coast is here. The next retreat into the sea loses the war." : ""),
    }[result.reason];
    if ("phase" in view) {
      if (!result.final) el("hint").textContent += " Deployment begins shortly.";
    } else {
      if (result.final) actionButton("New war", showSetup);
      else actionButton("Deploy next battle", () => void send({ type: "next" }));
      const { difficulty, playerSide } = view;
      actionButton("Quick rematch", () => void send({
        type: "new", options: { settings: battle.settings, difficulty, playerSide },
      }), false);
    }
    const key = view.replayKey;
    if (key) {
      const watch = actionButton(icon("replay") + " Watch replay", () => void requestReplay(key, watch, watchReplay), false);
      const save = actionButton(icon("download") + " Download replay", () => void requestReplay(key, save), false);
    } else if (result.final) el("hint").textContent += " Recording unavailable.";
  } else if ("watching" in view) {
    el("phase").textContent = "Kings choosing orders";
    el("hint").textContent = title(battle.first) + " acts first this turn.";
  } else if ("phase" in view && view.locked) {
    el("phase").textContent = k && automaticKing(k) ? "Your king is asleep" : "Order locked";
    el("hint").textContent = "Waiting for the opposing king.";
  } else if (k && automaticKing(k)) {
    el("phase").textContent = "Your king is asleep";
    el("hint").textContent = "Your king will miss this action and wake up.";
    // Leave a short break for rewind and pause before the forced turn.
    automaticAt = automaticPaused ? null : performance.now() + 1000;
    actionButton(automaticPaused ? "Resume automatic turns" : "Pause automatic turns", () => {
      automaticPaused = !automaticPaused;
      render();
    }, false);
    actionButton("Play next turn", () => void send({ type: "advance" }));
  } else if (k) {
    if ("phase" in view) actionButton("Confirm · " + orderLabel(view.queued), confirmOrder);
    el("phase").textContent = "Command your king";
    const lead = title(battle.first) + " acts first. ";
    const controls = "Select with arrows, the number pad or a tap. Space or 5 selects Hold. " +
      "Enter confirms (default Hold), or tap the selection again." +
      (remaining === null ? "" : " The last choice stands when time runs out.");
    el("hint").textContent = lead + controls +
      (atSea(battle.front, view.playerSide, battle.settings) ? " The sea is behind you. Retreating loses the war."
        : !withdraw.hidden ? " Use the " + (view.playerSide === "gold" ? "left" : "right") + " arrow to withdraw to reserve." : "");
  }
  if (battle.events.length) report("Turn " + pad(battle.turn - 1) + " report", battle.events.map(describe));
  else if (k && !("watching" in view)) describeUnit(k);
}

function showInactivity(turns: number, engaged: boolean, settings = view.battle.settings) {
  const gem = el("inactivity");
  const limit = stalemateLimit(settings);
  const lastChance = turns === limit - 1;
  gem.classList.toggle("unbroken", !engaged);
  gem.classList.toggle("last-chance", lastChance);
  gem.style.setProperty("--quiet", String(turns / limit));
  gem.setAttribute("aria-valuemax", String(limit));
  gem.setAttribute("aria-valuenow", String(turns));
  gem.title = lastChance ? "One turn left to prevent a stalemate"
    : turns + " of " + limit + " turns without progress before a stalemate";
  if (!engaged) gem.title += ". No progress yet this battle.";
  gem.setAttribute("aria-valuetext", gem.title);
}

function drawMeter(battle: View["battle"]) {
  const { front, settings: { coast } } = battle;
  el("front").textContent = !coast ? "Last stand" : front ? `Front · ${front > 0 ? "Gold" : "Red"} +${Math.abs(front)} / ${coast}` : "Front · Even";
  showInactivity(battle.inactiveTurns, hasProgress(battle), battle.settings);
  el("meter").style.setProperty("--loss", Math.max(0, -front) / (coast || 1) * 100 + "%");
  el("meter").style.setProperty("--gain", Math.max(0, front) / (coast || 1) * 100 + "%");
}

function render() {
  cancelDrag();
  automaticAt = null;
  const { round, turn, result } = view.battle;
  drawMeter(view.battle);
  el("round").textContent = "Battle " + pad(round);
  const k = king(draft, view.playerSide);
  const order = !("watching" in view) && !view.deploying && !result && k && !automaticKing(k) && !("phase" in view && view.phase === "playback")
    ? " · " + orderLabel(view.queued) : "";
  el("turn").textContent = view.deploying || result?.reason === "forfeit" ? "" : "Turn " + pad(result ? turn - 1 : turn) + order;
  el("placement").hidden = view.placementRemaining === null;
  el("shop").hidden = !view.deploying || !acceptingInput();
  document.body.classList.toggle("deploying", view.deploying);
  button("undo").disabled = !("canRewind" in view && view.canRewind);
  button("replay").disabled = !replayStart || view.remaining !== null;
  button("reset").disabled = false;
  drawReserve();
  el("actions").replaceChildren();
  el("details").replaceChildren();
  drawBoard();
  if (view.deploying) deployment();
  else battlePanel();
  el("debug").hidden = !debug || "phase" in view;
  if (debug && !("phase" in view)) {
    el("debug").textContent = "Developer · HP / max · L C F E\n" + draft.map(u => {
      const values = u.debug;
      if (!values) return square(u) + "  pending";
      const pools = values.hp.map((v, i) => v + "/" + values.max[i]).join("  ");
      const armour = values.armour ? "\n    Armour L +" + values.armour[0] + "  C +" + values.armour[1] : "";
      return square(u) + "  " + pools + armour;
    }).join("\n");
  }
}

async function playback(start: View["battle"], events: View["battle"]["events"], replay: boolean,
    controller = new AbortController(), elapsed = 0) {
  keys.clear();
  automaticAt = null;
  const gate = new PlaybackGate();
  let atBoundary = false;
  playing = true;
  document.body.classList.add("playing");
  showInactivity(start.inactiveTurns, hasProgress(start));
  draft = start.units;
  fallen = start.fallen;
  pillars = start.pillars;
  boulders = start.boulders;
  button("undo").disabled = button("replay").disabled = button("reset").disabled = true;
  el("debug").hidden = true;
  el("actions").replaceChildren();
  const pause = actionButton("Pause after action", () => {
    if (gate.paused) gate.resume();
    else gate.pause();
    updateControls();
  }, false);
  const step = actionButton("Next action", () => {
    if (!gate.paused || !atBoundary || controller.signal.aborted) return;
    atBoundary = false;
    gate.step();
    updateControls();
  }, false);
  pause.hidden = step.hidden = "phase" in view;
  function updateControls() {
    pause.textContent = gate.paused ? "Resume playback" : "Pause after action";
    pause.setAttribute("aria-pressed", String(gate.paused));
    // Keep keyboard focus on Next action while its animation plays.
    step.setAttribute("aria-disabled", String(!gate.paused || !atBoundary));
  }
  updateControls();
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
      atBoundary = true;
      updateControls();
      if (!await gate.wait(controller.signal)) break;
      atBoundary = false;
      updateControls();
      lines.push(describe(event));
      el("hint").textContent = lines.at(-1)!;
      report("Action " + lines.length + " of " + events.length, lines);
      const duration = eventDuration(event, replay, start.settings.actionMs);
      if (elapsed < duration) {
        sounds.play(event, duration - elapsed);
        await animateEvent(event, controller.signal, duration - elapsed);
        if (controller.signal.aborted) break;
      }
      elapsed = Math.max(0, elapsed - duration);
      if (breaksStalemate(event)) showInactivity(0, true);
      draft = afterEvent(draft, event);
      fallen = fallenAfter(fallen, event);
      pillars = pillarsAfter(pillars, event);
      boulders = bouldersAfter(boulders, event);
      drawBoard();
    }
  } finally {
    playing = false;
    document.body.classList.remove("playing");
    draft = structuredClone(view.battle.units);
    fallen = view.battle.fallen;
    pillars = view.battle.pillars;
    boulders = view.battle.boulders;
  }
}

function prepareScreen(previous: View | RoomView | undefined, creating: boolean) {
  if (creating) {
    buildField(view.battle.settings);
    el(view.playerSide + "-seat").textContent = "You";
    el(other(view.playerSide) + "-seat").textContent = "phase" in view ? "Player" : view.difficulty + " AI";
    const live = "phase" in view;
    el("join-room").hidden = true;
    el("room-status").hidden = !live;
    button("undo").hidden = button("replay").hidden = live;
    el("reset-label").textContent = "watching" in view ? "Stop watching" : live ? "Leave room" : "New war";
    if (live) rooms.labelSeats();
    el("setup").hidden = true;
    el("game").hidden = button("reset").hidden = false;
    el("alert").textContent = "";
    window.scrollTo(0, 0);
  }
  const now = performance.now();
  deadline = view.remaining === null ? null : now + view.remaining;
  placementDeadline = view.placementRemaining === null ? null : now + view.placementRemaining;
  updateClock();
  const sameDeployment = previous?.deploying && previous.id === view.id && view.deploying;
  if (view.deploying && !sameDeployment && view.battle.round > 1) {
    cells[cursorIndex]!.button.tabIndex = -1;
    const { width, height } = view.battle.settings;
    cursorIndex = width * Math.floor((height - 1) / 2) + home(view.playerSide, view.battle.settings);
  }
  selection.update(view.deploying ? view.battle.reserve : [], sameDeployment ? previous.battle.reserve : undefined, view.playerSide);
}

function renderSnapshot() {
  draft = structuredClone(view.battle.units);
  fallen = view.battle.fallen;
  pillars = view.battle.pillars;
  boulders = view.battle.boulders;
  render();
}

// Borrow only the renderer. The finished match (including its rematch vote
// and Practice rewind position) stays untouched while the viewer is open.
function watchReplay(war: Replay) {
  if (busy || playing || closeViewer) return;
  const fromSetup = el("game").hidden;
  if (!fromSetup && !view.replayKey) return;
  const tools = el("sound").parentElement!;
  keys.clear();
  cancelDrag();
  el("game").hidden = button("reset").hidden = false;
  el("setup").hidden = el("join-room").hidden = tools.hidden = el("live-panel").hidden = true;
  el("transport").hidden = el("viewer").hidden = false;
  el("viewer-audio").append(el("sound"));
  el("reset-label").textContent = "Exit replay";
  el("game").classList.add("viewing");
  board.inert = true;
  buildField(war.settings, "gold");
  window.scrollTo(0, 0);
  const dispose = openViewer(war, sounds, frame => {
    const snapshot = { ...frame, settings: war.settings, events: [] };
    draft = frame.units;
    fallen = frame.fallen;
    pillars = frame.pillars;
    boulders = frame.boulders;
    drawMeter(snapshot);
    drawBoard(snapshot);
    drawReserve(snapshot);
  }, () => closeViewer?.());
  closeViewer = () => {
    closeViewer = undefined;
    dispose();
    el("transport").hidden = el("viewer").hidden = true;
    el("live-panel").hidden = tools.hidden = false;
    tools.insertBefore(el("sound"), el("undo"));
    el("game").classList.remove("viewing");
    board.inert = false;
    if (fromSetup) {
      showSetup();
      button("open-replay").click();
    } else {
      prepareScreen(undefined, true);
      renderSnapshot();
      el("actions").querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    }
  };
}

// A phase push supersedes unfinished local animations, even in a background
// tab. Serialise the cleanup before drawing the next snapshot.
let drawing = Promise.resolve();
function receive(code: string, state: PlayerMatchView | PublicMatchView, now: number, error?: string) {
  if (closeViewer && view?.id === code && state.phase === "finished") return;
  closeViewer?.();
  // A stale command may be declined just after the playback push. Both
  // snapshots describe the same turn, so keep its animation running.
  if (livePlayback && "phase" in view && view.id === code && view.phaseId === state.phaseId) return;
  livePlayback?.abort();
  const arrived = performance.now();
  drawing = drawing.then(async () => {
    const previous = view;
    const creating = el("game").hidden || previous.id !== code;
    const changed = creating || !("phase" in previous) || previous.phaseId !== state.phaseId;
    const queued = !changed && "locked" in state && !state.locked && !error ? pendingOrder : null;
    busy = false;
    sendingOrder = pendingOrder = null;
    if (changed) keys.clear();
    replayStart = null;
    const remaining = state.deadline === null ? null : Math.max(0, state.deadline - now - (performance.now() - arrived));
    // The public camera keeps Gold on the left. It has no seat sequence
    // or private order and cannot enter the player command path.
    const screen = "playerSide" in state ? state : { ...state, watching: true, playerSide: "gold", locked: true, queued: null } as const;
    view = { ...screen, id: code, deploying: state.phase === "deployment",
      placementRemaining: state.phase === "deployment" ? remaining : null,
      remaining: state.phase === "orders" ? remaining : null };
    prepareScreen(previous, creating);
    el("alert").textContent = error ?? "";
    if (state.playbackFrom && changed) {
      cancelDrag();
      el("shop").hidden = el("placement").hidden = true;
      document.body.classList.remove("deploying");
      el("round").textContent = "Battle " + pad(state.battle.round);
      drawReserve();
      const { events, settings } = state.battle;
      const total = events.reduce((ms, event) => ms + eventDuration(event, false, settings.actionMs), 0);
      livePlayback = new AbortController();
      await playback(state.playbackFrom, events, false, livePlayback, Math.max(0, total - (remaining ?? 0)));
      livePlayback = undefined;
    }
    renderSnapshot();
    if (queued) void send(queued);
  }).catch(error => {
    console.error(error);
    el("alert").textContent = "Could not display this turn. Reload to recover your seat.";
  });
}

function exitRoom() {
  closeViewer?.();
  livePlayback?.abort();
  drawing = drawing.then(() => {
    busy = false;
    sendingOrder = pendingOrder = null;
    showSetup();
  });
  return drawing;
}

function showSetup() {
  if (playing || busy) return;
  cancelDrag();
  keys.clear();
  pendingOrder = deadline = placementDeadline = automaticAt = null;
  el("game").hidden = button("reset").hidden = true;
  el("setup").hidden = false;
  el("join-room").hidden = false;
  document.body.classList.remove("deploying");
  window.scrollTo(0, 0);
}

async function send(command: Command | { type: "new"; options: PracticeOptions } | "refresh") {
  if (playing) return;
  const isOrder = typeof command === "object" && command.type === "order";
  if (isOrder && deadline !== null && performance.now() >= deadline) return;
  if (busy) {
    // Coalesce revisions, but never overwrite an explicit confirmation.
    if (isOrder && sendingOrder && !sendingOrder.confirm && !pendingOrder?.confirm) pendingOrder = command;
    return;
  }
  const creating = typeof command === "object" && command.type === "new";
  const previous = view;
  automaticAt = null;
  if (isOrder) sendingOrder = command;
  else keys.clear();
  busy = true;
  const alert = el(creating && !el("setup").hidden ? "setup-error" : "alert");
  alert.textContent = "";
  if (command !== "refresh" && command.type !== "new" && "phase" in view) {
    if ("watching" in view || !acceptingInput() || !rooms.send(view, command)) {
      busy = false;
      sendingOrder = null;
    }
    return;
  }
  if (creating) button("start").disabled = button("join-room").disabled = button("ranked").disabled = button("open-replay").disabled = true;
  try {
    const url = "/api/practice" + (creating ? (debug ? "?debug=1" : "") : "/" + view.id);
    const response = await gameRequest(url, command === "refresh" ? {} : {
      method: "POST", headers: { "Content-Type": "application/json",
        ...(creating && previous && "version" in previous && { "X-Replace-Practice": previous.id }) },
      body: JSON.stringify(creating ? command.options : { version: "version" in previous ? previous.version : undefined, ...command }),
    });
    if (response.status === 404) throw new Error("This practice session expired. Start a new war.");
    if (response.status === 429) throw new Error("Too many requests. Wait a moment and try again.");
    if (response.status === 503) throw new Error("Practice is full. Try again later.");
    if (!response.ok && response.status !== 409) throw new Error("Order declined. Try again.");
    view = await response.json() as View;
    if (typeof command === "object" && command.type === "rewind") automaticPaused = true;
    const royal = king(view.battle.units, view.playerSide);
    if (view.deploying || !royal || !automaticKing(royal)) automaticPaused = false;
    prepareScreen(previous, creating);
    if (previous?.id === view.id && previous.battle.round === view.battle.round &&
      previous.battle.turn + 1 === view.battle.turn) {
      replayStart = previous.battle;
      await playback(replayStart, view.battle.events, false);
    } else if (creating || (typeof command === "object" && ["rewind", "next", "deploy"].includes(command.type))) {
      replayStart = null;
    }
    if (view.awaitingPlayback) {
      sendingOrder = pendingOrder = null;
      busy = false;
      await send({ type: "ready" });
      return;
    }
    renderSnapshot();
    if (response.status === 409) {
      pendingOrder = null;
      el("alert").textContent = previous.deploying
        ? "Placement ended before that change arrived." : "That turn has already closed.";
    }
  } catch (error) {
    pendingOrder = null;
    deadline = null;
    placementDeadline = null;
    updateClock();
    button("reset").disabled = false;
    alert.textContent = error instanceof TypeError ? "Can't reach the server. Check your connection and reload."
      : error instanceof Error ? error.message : "Please reload.";
  } finally {
    busy = false;
    if (creating) button("start").disabled = button("join-room").disabled = button("ranked").disabled = button("open-replay").disabled = false;
    const next = pendingOrder;
    sendingOrder = pendingOrder = null;
    if (isOrder && next && view.battle.turn === previous.battle.turn) void send(next);
  }
}

function updateClock() {
  const end = placementDeadline ?? deadline;
  clock.hidden = end === null;
  if (end === null) return;
  const placement = placementDeadline !== null;
  const { deploySeconds, orderSeconds } = view.battle.settings;
  const duration = (placement ? deploySeconds : orderSeconds) * 1000;
  const left = Math.max(0, end - performance.now());
  const seconds = Math.ceil(left / 1000);
  const shown = reducedMotion.matches ? seconds * 1000 : left;
  clock.style.setProperty("--left", shown / duration * 100 + "%");
  if (clock.dataset.seconds !== String(seconds) || clock.getAttribute("aria-valuemax") !== String(duration / 1000)) {
    if (placement) {
      el("seconds").textContent = Math.floor(seconds / 60) + ":" + pad(seconds % 60);
      el("placement").classList.toggle("urgent", seconds <= 5);
    }
    clock.setAttribute("aria-label", placement ? "Time left to deploy" : "Time left to order your king");
    clock.setAttribute("aria-valuemax", String(duration / 1000));
    clock.dataset.seconds = String(seconds);
    clock.setAttribute("aria-valuenow", String(seconds));
    clock.setAttribute("aria-valuetext", seconds + (seconds === 1 ? " second left" : " seconds left"));
  }
  if (!left && !busy && !("phase" in view)) void send("refresh");
}

setInterval(() => {
  if (deadline !== null || placementDeadline !== null) updateClock();
  if (automaticAt !== null && performance.now() >= automaticAt && !busy && !playing && !guide.open && !document.hidden) {
    void send({ type: "advance" });
  }
}, 50);

el("roles").innerHTML = ([...ROLES, "pillar"] as const).map(r =>
  "<h3>" + icon(r) + title(r) + "</h3><p>" + lore[r] + "</p>").join("");
button("replay").onclick = async () => {
  if (!replayStart || busy || playing || view.remaining !== null) return;
  await playback(replayStart, view.battle.events, true);
  render();
};
el("undo").onclick = () => void send({ type: "rewind" });
el("reset").onclick = () => {
  if (closeViewer) return closeViewer();
  if (!("phase" in view)) return showSetup();
  if ("watching" in view || view.battle.result?.final) void rooms.leave();
  else rooms.concede();
};
el("help").onclick = () => {
  keys.clear();
  guide.showModal();
};
soundControl();
scenery();
setupReplayFiles(watchReplay);
const editRules = setupForm(options => void send({ type: "new", options }), (settings, side) => rooms.host(settings, side));
const rooms = setupRooms(receive, exitRoom, editRules);
