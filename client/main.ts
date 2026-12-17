import {
  at, automatic, GOAL, HEIGHT, king, legal, ROLES, same, square, WIDTH,
} from "../shared/game.js";
import type { Cell, Order, Role, Unit } from "../shared/game.js";
import type { Command, View } from "../shared/protocol.js";

const el = (id: string) => document.getElementById(id)!;
const icon = (name: string) => '<svg aria-hidden="true"><use href="/icons.svg#' + name + '"/></svg>';
const pad = (n: number) => String(n).padStart(2, "0");
const board = el("board");
const guide = el("guide") as HTMLDialogElement;
const forecast = el("forecast") as HTMLInputElement;
let view: View;
let draft: Unit[] = [];
let focusId = "";
let timed = false;
let busy = false;
let deadline: number | null = null;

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

const cells = Array.from({ length: WIDTH * HEIGHT }, (_, i) => {
  const cell = { x: i % WIDTH, y: Math.floor(i / WIDTH) };
  const button = document.createElement("button");
  button.tabIndex = i === WIDTH * 3 + 1 ? 0 : -1;
  button.onclick = () => choose(cell);
  button.onfocus = () => {
    for (const c of cells) c.button.tabIndex = c.button === button ? 0 : -1;
  };
  button.onkeydown = e => {
    let next = i;
    if (e.key === "ArrowUp") next -= WIDTH;
    else if (e.key === "ArrowDown") next += WIDTH;
    else if (e.key === "ArrowRight" && cell.x < WIDTH - 1) next++;
    else if (e.key === "ArrowLeft" && cell.x > 0) next--;
    else return;
    e.preventDefault();
    cells[next]?.button.focus();
  };
  board.append(button);
  return { cell, button };
});

function choose(cell: Cell) {
  if (!view || busy || view.battle.result) return;
  const actor = draft.find(u => u.id === focusId);
  const other = at(draft, cell);
  if (view.deploying) {
    if (cell.x >= WIDTH / 2) return;
    if (actor && !same(actor, cell)) {
      if (other) {
        other.x = actor.x;
        other.y = actor.y;
      }
      actor.x = cell.x;
      actor.y = cell.y;
      focusId = "";
    } else {
      focusId = actor ? "" : other?.id ?? "";
    }
    render();
  } else if (legal(draft, "gold", cell)) {
    void send({ type: "order", order: cell });
  }
}

function drawPlans() {
  const arrows: string[] = [];
  if (forecast.checked && view && !view.battle.result) {
    for (const u of draft) {
      if (u.role === "king") continue;
      const a = automatic(u, draft);
      if (a.kind === "hold" || a.kind === "withdraw") continue;
      const dest = a.kind === "move" ? a.to : a.target;
      const x = u.x * 100 + 50;
      const y = u.y * 100 + 50;
      const angle = Math.atan2(dest.y - u.y, dest.x - u.x) * 180 / Math.PI;
      const length = Math.hypot(dest.x - u.x, dest.y - u.y) * 100 - (a.kind === "move" ? 5 : 29);
      const color = a.kind === "move" ? "#fff7d6" : a.kind === "hit" ? "#ff7453" : "#90ffcb";
      arrows.push(`<g transform="translate(${x} ${y}) rotate(${angle})" fill="${color}" stroke="#2d281d" stroke-width="2">
        <path d="M28 -4H${length-16}v-8L${length} 0l-16 12v-8H28Z"/></g>`);
    }
  }
  el("paths").innerHTML = arrows.join("");
}

function drawBoard() {
  const { deploying, battle, queued } = view;
  const selected = deploying ? focusId : king(draft, "gold")?.id;
  for (const { cell, button } of cells) {
    const u = at(draft, cell);
    const active = !battle.result && u && selected === u.id;
    const choice = !deploying && !battle.result && legal(draft, "gold", cell);
    button.className = ["cell", (cell.x + cell.y) % 2 ? "dark" : "",
      deploying && cell.x >= WIDTH / 2 ? "enemyHalf" : "",
      active ? "selected" : choice ? u ? "attack" : "choice" : "",
      queued && queued !== "withdraw" && same(queued, cell) ? "queued" : ""].join(" ");
    const info = u ? ` · ${u.side} ${u.role} · ${u.hp}/${ROLES[u.role].hp} HP` : "";
    button.title = square(cell) + info + (u ? " · " + ROLES[u.role].rule : "");
    button.setAttribute("aria-label", square(cell) + info + (choice ? active ? " · hold" : u ? " · strike" : " · step" : ""));
  }
  for (const piece of el("pieces").querySelectorAll(".piece")) {
    if (!draft.some(u => "piece-" + u.id === piece.id)) piece.remove();
  }
  for (const u of draft) {
    const id = "piece-" + u.id;
    const piece = el(id) ?? document.createElement("div");
    piece.id = id;
    piece.className = "piece " + u.role;
    piece.style.left = u.x * 100 / WIDTH + "%";
    piece.style.top = u.y * 100 / HEIGHT + "%";
    const life = Array.from({ length: ROLES[u.role].hp }, (_, i) => i < u.hp ? '<i class="live"></i>' : "<i></i>").join("");
    piece.innerHTML = `<div class="token ${u.side}">${icon(u.role)}</div><div class="life">${life}</div>`;
    if (!piece.isConnected) el("pieces").append(piece);
  }
  drawPlans();
}

function actionButton(text: string, fn: () => void, primary = true) {
  const b = document.createElement("button");
  b.className = primary ? "primary" : "secondary";
  b.innerHTML = text;
  b.onclick = fn;
  el("actions").append(b);
}

function describeUnit(u: Unit) {
  const meta = ROLES[u.role];
  el("details").innerHTML = `<div class="row">${icon(u.role)}<strong>${meta.name} · ${square(u)}</strong>
    <span>${u.hp} / ${meta.hp} HP</span></div><p>${meta.rule}</p>`;
}

function deployment() {
  el("phase").textContent = "Deploy your army";
  const selected = draft.find(u => u.id === focusId);
  el("hint").textContent = selected
    ? "Choose a square on your half to move or swap. Tap the same piece to deselect."
    : "Select any gold piece to move it. Select a follower to change its role.";
  if (selected) {
    describeUnit(selected);
    if (selected.role !== "king") {
      const choices = document.createElement("div");
      choices.className = "choices";
      for (const role of ["knight", "archer", "healer"] as const) {
        const button = document.createElement("button");
        button.textContent = ROLES[role].name;
        button.className = role === selected.role ? "current" : "";
        button.disabled = role === "healer" && draft.some(u => u.side === "gold" && u.role === "healer" && u !== selected);
        button.onclick = () => {
          if (busy) return;
          selected.role = role;
          selected.hp = ROLES[role].hp;
          render();
        };
        choices.append(button);
      }
      el("details").append(choices);
    }
  } else {
    el("details").innerHTML = "<p>Slay the Red king or advance the front six squares. Your king is the only piece you command in battle.</p>";
  }
  el("actions").innerHTML = '<label><input type="checkbox" id="timed">Five-second turns</label>';
  const clock = el("timed") as HTMLInputElement;
  clock.checked = timed;
  clock.onchange = () => { timed = clock.checked; };
  actionButton(icon("swords") + " Begin battle", () => {
    const army = draft.filter(u => u.side === "gold").map(({ x, y, role }) => ({ x, y, role }));
    void send({ type: "deploy", army, timed });
  });
}

function orderLabel(order: Order | null) {
  if (order === "withdraw") return "Withdraw";
  const k = king(draft, "gold")!;
  if (!order || same(k, order)) return "Hold";
  return (at(draft, order) ? "Strike " : "Step to ") + square(order);
}

function battlePanel() {
  const { battle, remaining, queued } = view;
  const { result } = battle;
  const k = king(draft, "gold");
  if (result) {
    const who = result.winner === "gold" ? "Gold" : "Red";
    el("phase").textContent = result.winner === "draw" ? (result.final ? "War drawn" : "Both sides retreat")
      : who + " wins the " + (result.final ? "war" : "battle");
    el("hint").textContent = {
      regicide: result.winner === "draw" ? "Both kings fell in the same exchange."
        : result.winner === "gold" ? "The Red king fell. The war is yours." : "Your king fell. The war is over.",
      conquest: who + " reached the territorial goal.",
      withdrawal: "You withdrew your king and conceded ground.",
      rout: result.winner === "draw" ? "Both forces withdrew. The front stays put." : "The defeated army ran out of fighters. Its king escaped.",
      stalemate: "Neither side broke through in 24 turns.",
    }[result.reason];
    actionButton(result.final ? "New war" : "Deploy next battle", () => void send(result.final ? "new" : { type: "next" }));
  } else if (k) {
    el("phase").textContent = "Command your king";
    el("hint").textContent = "Tap a marked square to step, an adjacent enemy to strike, or your king to hold.";
    if (remaining !== null) el("turn").innerHTML = '<span id="countdown" data-order="' + orderLabel(queued) + '"></span>';
    const give = (order: Order) => void send({ type: "order", order });
    actionButton(remaining === null ? "Hold position" : "Queue hold", () => give({ x: k.x, y: k.y }));
    if (k.x === 0) actionButton("Withdraw and concede ground", () => give("withdraw"), false);
  }
  if (battle.log.length) {
    el("details").innerHTML = '<div class="eyebrow">Turn ' + pad(battle.turn - 1) + ' report</div><ol tabindex="0"></ol>';
    for (const line of battle.log) {
      const entry = document.createElement("li");
      entry.textContent = line;
      el("details").querySelector("ol")!.append(entry);
    }
  } else if (k) describeUnit(k);
}

function render() {
  const { front, round, turn, result } = view.battle;
  el("front").textContent = front ? `Front · ${front > 0 ? "Gold" : "Red"} +${Math.abs(front)}` : "Front · Even";
  el("meter").innerHTML = Array.from({ length: GOAL * 2 + 1 }, (_, i) => {
    const x = i - GOAL;
    if (!x) return "<b></b>";
    return x > 0 && x <= front ? '<i class="gain"></i>' : x < 0 && x >= front ? '<i class="loss"></i>' : "<i></i>";
  }).join("");
  el("round").textContent = "Battle " + pad(round);
  el("turn").textContent = view.deploying ? "Practice" : "Turn " + pad(result ? turn - 1 : turn);
  (el("undo") as HTMLButtonElement).disabled = !view.canRewind;
  el("actions").replaceChildren();
  el("details").replaceChildren();
  drawBoard();
  if (view.deploying) deployment();
  else battlePanel();
}

async function send(command: Command | "new" | "refresh") {
  if (busy) return;
  busy = true;
  el("alert").textContent = "";
  try {
    const url = "/api/practice" + (command === "new" ? "" : "/" + view.id);
    const response = await fetch(url, command === "refresh" ? {} : {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command === "new" ? {} : { version: view.version, ...command }),
    });
    if (response.status === 404) throw new Error("This practice session expired. Start a new war.");
    if (!response.ok && response.status !== 409) throw new Error("Order declined. Try again.");
    view = await response.json() as View;
    deadline = view.remaining === null ? null : performance.now() + view.remaining;
    draft = structuredClone(view.battle.units);
    focusId = "";
    render();
    if (response.status === 409) el("alert").textContent = "That turn has already closed.";
  } catch (error) {
    deadline = null;
    el("alert").textContent = error instanceof TypeError ? "Can't reach the local server. Check the terminal and reload."
      : error instanceof Error ? error.message : "Please reload.";
  } finally {
    busy = false;
  }
}

setInterval(() => {
  if (deadline === null) return;
  const left = Math.max(0, deadline - performance.now());
  const display = el("countdown");
  if (display) display.textContent = "T" + pad(view.battle.turn) + " · " + display.dataset.order + " · " + (left / 1000).toFixed(1) + " s";
  if (!left && !busy) void send("refresh");
}, 50);

el("ranks").innerHTML = Array.from({ length: HEIGHT }, (_, i) => "<span>" + (i + 1) + "</span>").join("");
el("files").innerHTML = cells.slice(0, WIDTH).map(({ cell }) => "<span>" + square(cell)[0] + "</span>").join("");
el("roles").innerHTML = (Object.keys(ROLES) as Role[]).map(r =>
  "<p>" + icon(r) + "<strong>" + ROLES[r].name + "</strong> · " + ROLES[r].rule + "</p>").join("");
forecast.onchange = drawPlans;
el("undo").onclick = () => void send({ type: "rewind" });
el("reset").onclick = () => void send("new");
el("help").onclick = () => guide.showModal();
scenery();
void send("new");
