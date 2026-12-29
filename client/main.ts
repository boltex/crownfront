import {
  at, atSea, automaticKing, bouldersAfter, breaksStalemate, deploymentSpace, fallenAfter, FOLLOWER_COST, hasProgress, inDeploymentZone, inside, king, legal, owner,
  pillarsAfter, recruitCount, RECRUITS, ROLES, same, square, steps
} from "../shared/board.js";
import type { Cell, Order, Role } from "../shared/board.js";
import type { Command, Difficulty, View, VisibleUnit } from "../shared/protocol.js";
import { fieldCells, stalemateLimit } from "../shared/settings.js";
import type { WarSettings } from "../shared/settings.js";
import { setupForm } from "./setup.js";
import { dropAt, KingKeys, placementAt, ReserveSelection, sameOrder } from "./commands.js";
import { afterEvent, animateEvent, describe, eventDuration, PlaybackGate, title } from "./playback.js";
import { BattleSounds } from "./audio.js";

const lore: Record<Role | "pillar", string> = {
  king: "The little dent above the left ear is older than either kingdom. Each new sovereign promises to have it hammered out.",
  knight: "A strip of blue cloth winds around every sword grip, cut from the sail of the first ship to find this shore.",
  mercenary: "At the Copper Stag, the innkeeper accepts two kinds of currency. The second is a good story about a bad employer.",
  guard: "Inside every helm of the palace watch, a child of the city has scratched a name for luck.",
  pikemen: "They cut their first pikes from the orchard fence. The trees still blossom on the anniversary of the siege.",
  amazon: "At the first thaw, the huntresses hang ribbons from the trees to mark the paths they walked in winter.",
  leprechaun: "The cobbler leaves one shoe on the windowsill every harvest. By morning it always has a silver buckle.",
  monk: "The monastery bell has been cracked for a hundred years. The brothers still rise before it rings.",
  automaton: "Someone carved a set of initials inside its brass casing. The machine has its own theory about whose they are.",
  ogre: "The bridge keeper leaves a loaf on the parapet each morning. The Ogre takes it and leaves the bridge standing.",
  priest: "The chapel keeps two registers, one for baptisms and one for burials. In the oldest volumes, a few names appear twice.",
  elf: "A silver leaf pinned behind the ear marks a promise made before the oldest tree in the valley.",
  wolf: "The shepherds of the north road still leave a bowl of milk outside on the longest night.",
  beast: "The keeper swears he brought back only one striped cub. On foggy mornings, two sets of tracks circle his tent.",
  samurai: "Beneath the lacquer of each helm lies a poem. The smith alone has read them all.",
  barbarian: "Every axe in the north bears two names. One belongs to the smith. The other belongs to the tree.",
  berserker: "The old smith swears he forged a single axe that winter. Both bear his mark.",
  zombie: "The gravedigger swears he heard someone humming an old harvest song under the bridge. He knew the voice.",
  ghoul: "The sexton counts the graves each morning. Lately he has taken to counting the shovels, too.",
  pillar: "The stonecutters carved a name on each capital. Rain has taken all but the first letter.",
  archer: "The yews of the western abbey have a name for every wind. The children there learn them before they learn their letters.",
  healer: "Look closely at the silver leaves on their collars. Each bears the name of a village that has vanished from the maps.",
  shaman: "The drum is older than the road. On still nights, the hills answer its last beat.",
  squire: "Every page in the royal armoury knows the tale of the little brass buckle that saved the crown.",
  flagbearer: "A strip of cloth from every village in the realm is sewn into the hem of the royal standard.",
  sorcerer: "At the college on the headland, the bells sometimes ring thirteen times at noon. Nobody agrees on which bell rang twice.",
  wizard: "The old tower has no roof. On stormy nights, the apprentices carry their desks upstairs.",
  efreet: "At the brass market, a lamp with no wick costs a silver piece. A lamp that whispers your name costs a kingdom.",
  catapult: "The quarrymen carve their initials into every stone. Last spring a mason found his grandfather’s name in the palace roof.",
  fairy: "At dusk, the moths bring her news of every candle still burning in the valley.",
  witch: "The village has two wells. She draws water from one and watches her reflection in the other.",
  ghost: "At roll call the captain still reads the names of the lost. On foggy mornings, some of them answer.",
  necromancer: "The abbey keeps a book of the departed. A hooded visitor comes each winter to correct the spelling of their names.",
  skeleton: "A ferryman once found a wedding ring on a finger of bare bone. He left it there.",
};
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
let view: View;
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
placementCursor.className = "token gold placement-cursor";
placementCursor.setAttribute("aria-hidden", "true");
function pointAt(cell: HTMLButtonElement, x = "50%", y = "50%") {
  if (placementCursor.parentElement !== cell) cell.append(placementCursor);
  placementCursor.style.left = x;
  placementCursor.style.top = y;
}

function buildField({ width, height, orderSeconds }: WarSettings) {
  const field = el("game");
  field.style.setProperty("--columns", String(width));
  field.style.setProperty("--rows", String(height));
  el("paths").setAttribute("viewBox", "0 0 " + width * 100 + " " + height * 100);
  el("pieces").replaceChildren();
  board.replaceChildren();
  cursorIndex = width * Math.floor((height - 1) / 2) + 1;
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
  const k = king(view.battle.units, "gold")!;
  void send({ type: "order", order: selectedOrder() ?? { x: k.x, y: k.y }, confirm: true });
}

function tapOrder(order: Order) {
  if (!legal(view.battle, "gold", order)) return;
  if (sameOrder(selectedOrder(), order)) confirmOrder();
  else void send({ type: "order", order });
}

withdraw.onclick = () => {
  // Once withdrawal is selected, Space must still be able to change it to Hold.
  withdraw.blur();
  tapOrder("withdraw");
};

const keys = new KingKeys(order => {
  if (legal(view.battle, "gold", order)) void send({ type: "order", order });
}, confirmOrder);

// Capture king commands even when focus is outside the board.
document.addEventListener("keydown", e => {
  if (!el("setup").hidden || guide.open || e.defaultPrevented || e.isComposing || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
  if (playing || view?.awaitingPlayback) {
    if (e.key.startsWith("Arrow") && (e.target === document.body || e.target instanceof HTMLButtonElement)) {
      e.preventDefault();
    }
    return;
  }
  if (!view || view.deploying || view.battle.result || (busy && !sendingOrder)) return;
  if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input, textarea, select"))) return;
  // Leave focused toolbar buttons and playback controls to the browser.
  if ((e.key === " " || e.key === "Enter") && e.target instanceof HTMLButtonElement && !board.contains(e.target)) {
    if (e.target === withdraw && e.repeat) e.preventDefault();
    return;
  }
  const k = king(draft, "gold");
  if (!k || automaticKing(k) || !keys.keyDown(k, e)) return;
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
  const command = dropAt(view.battle, drag.unit, target.cell);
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
  if (!view || (busy && !sendingOrder) || playing || view.battle.result) return;
  if (view.deploying) {
    const command = placementAt(view.battle, cell, selection.id);
    if (command) return void send(command);
    const unit = at(draft, cell);
    if (unit?.side === "gold" && unit.source === "survivor") describeUnit(unit);
  } else tapOrder(cell);
}

function drawBoard() {
  const { deploying, battle, queued } = view;
  const { width, height } = battle.settings;
  navigating = deploying;
  cells[cursorIndex]!.button.tabIndex = navigating ? 0 : -1;
  if (navigating) board.classList.remove("keyboard-order");
  const royal = king(draft, "gold");
  const commander = !deploying && !playing && !battle.result && royal && !automaticKing(royal) ? royal : undefined;
  board.setAttribute("aria-label", playing || battle.result ? "Board" : deploying
    ? "Board. Use arrows to navigate and Enter to place a piece or return it to reserve."
    : commander ? "Board. Select with arrows or the number pad. Space or 5 selects Hold. Enter confirms." : "Board. Automatic turn.");
  const ready = deploying ? battle.reserve.find(u => u.id === selection.id) : undefined;
  if (ready && placementCursor.dataset.role !== ready.role) {
    placementCursor.dataset.role = ready.role;
    placementCursor.innerHTML = icon(ready.role);
  }
  if (!deploying) placementCursor.remove();
  withdraw.hidden = !commander || !legal(view.battle, "gold", "withdraw");
  if (commander && !withdraw.hidden) {
    const sea = atSea(battle.front, "gold", battle.settings);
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
    const placement = deploying ? placementAt(battle, cell, selection.id) : undefined;
    const outsideZone = deploying && !inDeploymentZone(battle, "gold", cell);
    const choice = !playing && !deploying && !battle.result && legal(view.battle, "gold", cell);
    const swap = choice && !active && u?.side === "gold";
    button.className = ["cell", (cell.x + cell.y) % 2 ? "dark" : "",
      outsideZone ? "outside-zone" : "",
      pillar && !u ? "blocked" : placement?.to ? "available" : placement ? "returnable" : "",
      active ? "selected" : swap ? "swap" : choice ? u ? "attack" : "choice" : "",
      !playing && queued && queued !== "withdraw" && same(queued, cell) ? "queued" : ""].join(" ");
    const identity = u?.role === "king" && u.possessed ? owner(u) + " king fighting for " + u.side : u?.side + " " + u?.role;
    const info = (pillar ? " · Pillar" : "") + (u ? " · " + identity + (deploying ? " · " + u.source : "") : "");
    const label = location + info + (u?.asleep ? " · Asleep" : "") + (u?.possessed ? " · Possessed" : "") +
      (u?.activation ? " · Gold follower " + u.activation + " in activation order" : "") +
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

function drawReserve() {
  const tray = el("reserve");
  const { battle, deploying } = view;
  tray.hidden = !deploying && !battle.reserve.length;
  tray.replaceChildren();
  for (const unit of battle.reserve) {
    if (deploying && unit.side !== "gold") continue;
    const item = document.createElement(deploying ? "button" : "span");
    item.className = "reserve-unit " + unit.side;
    item.innerHTML = icon(unit.role);
    item.title = title(unit.side) + " " + title(unit.role);
    item.setAttribute("aria-label", item.title + " · Reserve position " + (tray.childElementCount + 1));
    if (deploying) {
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
  tip.textContent = title(role) + (recruitCount(role) > 1 ? " ×" + recruitCount(role) : "");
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
  el("phase").textContent = "Deploy your pieces";
  const { coins, reserve } = view.battle;
  const ready = reserve.find(u => u.id === selection.id);
  el("purse").innerHTML = icon("coin") + coins.gold + (coins.gold === 1 ? " coin" : " coins");
  for (const offer of el("offers").querySelectorAll("button")) offer.disabled = coins.gold < FOLLOWER_COST;
  const { columns, levy } = view.battle.mobilization.gold;
  const zone = columns === 1 ? "column A" : "columns A–" + String.fromCharCode(64 + columns);
  const full = deploymentSpace(view.battle, "gold") === 0;
  const instruction = full && !king(draft, "gold") ? "The last open square is reserved for your king."
    : full ? "Deployment zone full. Extra recruits stay in reserve."
      : ready ? "Deploy in " + zone + "."
        : coins.gold >= FOLLOWER_COST ? "Recruit for " + zone + " or begin battle." : "Your reserve is empty.";
  const fixed = draft.some(u => u.side === "gold" && u.source === "survivor");
  const placed = draft.some(u => u.side === "gold" && u.source !== "survivor");
  el("hint").textContent = (levy ? "Homeland levy +" + levy + ". " : "") + instruction +
    (draft.some(u => u.activation) ? " Placement sets activation order." : "") +
    (placed ? " Drag to move or swap. Tap to return to reserve." : "") +
    (fixed ? " Survivors (◆) stay put." : "");
  actionButton(icon("swords") + " Begin battle", () => {
    sounds.unlock();
    soundControl();
    void send({ type: "deploy" });
  });
  const note = king(draft, "gold")
    ? "Unspent coins and reserves carry over."
    : "An unplaced king starts at the rear when battle begins.";
  el("actions").insertAdjacentHTML("beforeend", '<p class="muster-note">' + note + "</p>");
}

function orderLabel(order: Order | null) {
  if (order === "withdraw") return atSea(view.battle.front, "gold", view.battle.settings) ? "Surrender" : "Withdraw";
  const k = king(draft, "gold")!;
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
  const k = king(draft, "gold");
  if (result) {
    el("phase").textContent = result.winner === null ? "The war ends in a draw"
      : title(result.winner) + " wins the " + (result.final ? "war" : "battle");
    const loser = result.winner === "gold" ? "The Red king" : "Your king";
    el("hint").textContent = {
      draw: "Both kings were dead at the end of the turn.",
      stalemate: "Stalemate after " + battle.inactiveTurns + " consecutive turns without progress.",
      regicide: loser + " was still fallen at the end of the turn.",
      capture: loser + " was led off the field by a Ghost. Victory by capture.",
      sea: loser + " went into the sea. There was no land left to retreat to.",
      withdrawal: loser + " withdrew to the reserve." +
        (Math.abs(battle.front) === battle.settings.coast ? " The coast is here. The next retreat into the sea loses the war." : ""),
    }[result.reason];
    if (result.final) actionButton("New war", showSetup);
    else actionButton("Deploy next battle", () => void send({ type: "next" }));
    actionButton("Quick rematch", () => void send({ type: "new", settings: battle.settings, difficulty: view.difficulty }), false);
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
    el("phase").textContent = "Command your king";
    const lead = title(battle.first) + " acts first. ";
    const controls = "Select with arrows, the number pad or a tap. Space or 5 selects Hold. " +
      "Enter confirms (default Hold), or tap the selection again." +
      (remaining === null ? "" : " The last choice stands when time runs out.");
    el("hint").textContent = lead + controls +
      (atSea(battle.front, "gold", battle.settings) ? " The sea is behind you. Retreating loses the war."
        : !withdraw.hidden ? " Use the left arrow to withdraw to reserve." : "");
  }
  if (battle.events.length) report("Turn " + pad(battle.turn - 1) + " report", battle.events.map(describe));
  else if (k) describeUnit(k);
}

function showInactivity(turns: number, engaged: boolean) {
  const gem = el("inactivity");
  const limit = stalemateLimit(view.battle.settings);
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

function render() {
  cancelDrag();
  automaticAt = null;
  const { front, round, turn, result } = view.battle;
  const { coast } = view.battle.settings;
  el("front").textContent = !coast ? "Last stand" : front ? `Front · ${front > 0 ? "Gold" : "Red"} +${Math.abs(front)} / ${coast}` : "Front · Even";
  showInactivity(view.battle.inactiveTurns, hasProgress(view.battle));
  el("meter").style.setProperty("--loss", Math.max(0, -front) / (coast || 1) * 100 + "%");
  el("meter").style.setProperty("--gain", Math.max(0, front) / (coast || 1) * 100 + "%");
  el("round").textContent = "Battle " + pad(round);
  const k = king(draft, "gold");
  const order = !view.deploying && !result && k && !automaticKing(k) ? " · " + orderLabel(view.queued) : "";
  el("turn").textContent = view.deploying ? "" : "Turn " + pad(result ? turn - 1 : turn) + order;
  el("placement").hidden = view.placementRemaining === null;
  el("shop").hidden = !view.deploying;
  document.body.classList.toggle("deploying", view.deploying);
  button("undo").disabled = !view.canRewind;
  button("replay").disabled = !replayStart || view.remaining !== null;
  button("reset").disabled = false;
  drawReserve();
  el("actions").replaceChildren();
  el("details").replaceChildren();
  drawBoard();
  if (view.deploying) deployment();
  else battlePanel();
  el("debug").hidden = !debug;
  if (debug) {
    el("debug").textContent = "Developer · HP / max · L C F E\n" + draft.map(u => {
      const values = u.debug;
      if (!values) return square(u) + "  pending";
      const pools = values.hp.map((v, i) => v + "/" + values.max[i]).join("  ");
      const armour = values.armour ? "\n    Armour L +" + values.armour[0] + "  C +" + values.armour[1] : "";
      return square(u) + "  " + pools + armour;
    }).join("\n");
  }
}

async function playback(start: View["battle"], events: View["battle"]["events"], replay: boolean) {
  keys.clear();
  automaticAt = null;
  const controller = new AbortController();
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
      sounds.play(event, duration);
      await animateEvent(event, controller.signal, duration);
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

function showSetup() {
  if (playing || busy) return;
  cancelDrag();
  keys.clear();
  pendingOrder = deadline = placementDeadline = automaticAt = null;
  el("game").hidden = button("reset").hidden = true;
  el("setup").hidden = false;
  document.body.classList.remove("deploying");
  window.scrollTo(0, 0);
}

async function send(command: Command | { type: "new"; settings: WarSettings; difficulty: Difficulty } | "refresh") {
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
  if (creating) button("start").disabled = true;
  try {
    const url = "/api/practice" + (creating ? (debug ? "?debug=1" : "") : "/" + view.id);
    const response = await fetch(url, command === "refresh" ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(creating ? { settings: command.settings, difficulty: command.difficulty } : { version: view.version, ...command }),
    });
    if (response.status === 404) throw new Error("This practice session expired. Start a new war.");
    if (!response.ok && response.status !== 409) throw new Error("Order declined. Try again.");
    view = await response.json() as View;
    if (typeof command === "object" && command.type === "rewind") automaticPaused = true;
    const royal = king(view.battle.units, "gold");
    if (view.deploying || !royal || !automaticKing(royal)) automaticPaused = false;
    if (creating) {
      buildField(view.battle.settings);
      el("rival").textContent = view.difficulty + " AI";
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
      cursorIndex = width * Math.floor((height - 1) / 2);
    }
    selection.update(view.deploying ? view.battle.reserve : [], sameDeployment ? previous.battle.reserve : undefined);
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
    draft = structuredClone(view.battle.units);
    fallen = view.battle.fallen;
    pillars = view.battle.pillars;
    boulders = view.battle.boulders;
    render();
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
    alert.textContent = error instanceof TypeError ? "Can't reach the local server. Check the terminal and reload."
      : error instanceof Error ? error.message : "Please reload.";
  } finally {
    busy = false;
    if (creating) button("start").disabled = false;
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
  if (!left && !busy) void send("refresh");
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
el("reset").onclick = showSetup;
el("help").onclick = () => {
  keys.clear();
  guide.showModal();
};
soundControl();
scenery();
setupForm((settings, difficulty) => void send({ type: "new", settings, difficulty }));
