import { at, type Side } from "../shared/board.js";
import { DEFAULT_SETTINGS, fieldCells, isWarSettings, limits, openingPillars, timing } from "../shared/settings.js";
import type { WarSettings } from "../shared/settings.js";
import type { Difficulty, PracticeOptions } from "../shared/protocol.js";

const el = (id: string) => document.getElementById(id)!;
const icon = (name: string) => '<svg aria-hidden="true"><use href="/icons.svg#' + name + '"/></svg>';

function stepper(host: HTMLElement, name: string, range: typeof limits.width) {
  host.className = "stepper";
  const input = document.createElement("input");
  input.type = "number";
  input.inputMode = "numeric";
  input.required = true;
  input.id = host.id + "-value";
  input.setAttribute("aria-label", name);
  input.min = String(range.min);
  input.max = String(range.max);
  input.step = String(range.step);
  input.title = name + " (" + range.min + "–" + range.max + (range.step === 2 ? ", even" : "") + ")";
  function adjust(up: boolean) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = up ? "+" : "−";
    button.setAttribute("aria-label", (up ? "Increase " : "Decrease ") + name.toLowerCase());
    button.onclick = () => {
      if (up) input.stepUp();
      else input.stepDown();
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    return button;
  }
  host.append(adjust(false), input, adjust(true));
  return input;
}

function economyRow(key: "startingCoins" | "income", name: string) {
  const row = el(key);
  function amount(side: string) {
    const host = document.createElement("span");
    host.id = key + "-" + side;
    row.append(host);
    return stepper(host, side + " " + name, limits[key]);
  }
  const gold = amount("Gold");
  const link = document.createElement("button");
  link.type = "button";
  link.setAttribute("aria-label", "Link " + name);
  row.append(link);
  const red = amount("Red");
  function setLink(linked: boolean) {
    link.setAttribute("aria-pressed", String(linked));
    link.title = linked ? "Unlink to edit each side separately" : "Link both sides using Gold’s amount";
    link.innerHTML = icon(linked ? "linked" : "unlinked");
    if (linked) red.value = gold.value;
  }
  link.onclick = () => setLink(link.getAttribute("aria-pressed") !== "true");
  row.oninput = event => {
    if (link.getAttribute("aria-pressed") !== "true") return;
    if (event.target === gold) red.value = gold.value;
    else gold.value = red.value;
  };
  return {
    reset() {
      gold.value = String(DEFAULT_SETTINGS[key].gold);
      red.value = String(DEFAULT_SETTINGS[key].red);
      setLink(gold.value === red.value);
    },
    read: () => ({ gold: gold.valueAsNumber, red: red.valueAsNumber }),
  };
}

function preview(settings: WarSettings) {
  const { width, height, coast } = settings;
  const pillars = openingPillars(settings);
  const board = el("miniature");
  board.style.setProperty("--columns", String(width));
  board.style.setProperty("--rows", String(height));
  board.innerHTML = fieldCells(settings).map(cell => {
    const side = cell.x < width / 2 ? "gold" : "red";
    const king = (cell.x === 0 || cell.x === width - 1) && cell.y === Math.floor((height - 1) / 2);
    const piece = king ? '<span class="token ' + side + '">' + icon("king") + "</span>"
      : at(pillars, cell) ? icon("pillar") : "";
    return '<div class="cell ' + ((cell.x + cell.y) % 2 ? "dark" : "") + '">' + piece + "</div>";
  }).join("");
  el("dimensions").textContent = width + " × " + height;
  const total = width + coast * 2;
  el("extent").style.width = width / total * 100 + "%";
  el("span").textContent = coast ? total + " columns coast to coast" : "Single battle · Withdrawal ends the war";
}

export function setupForm(start: (options: PracticeOptions) => void, host: (settings: WarSettings, side: Side) => void) {
  const form = el("settings") as HTMLFormElement;
  const seats = el("seats");
  const playerSide = () => seats.querySelector<HTMLInputElement>("input:checked")!.value as Side;
  function describeSeats() {
    const rival = difficulty() === "player" ? "Guest" : "AI";
    el("gold-preview").textContent = playerSide() === "gold" ? "You" : rival;
    el("red-preview").textContent = playerSide() === "red" ? "You" : rival;
  }
  seats.onchange = describeSeats;
  const levels = el("difficulty");
  const preset = levels.querySelector<HTMLInputElement>('input[value="custom"]')!;
  if (levels.hasAttribute("data-preset")) {
    preset.disabled = false;
    preset.closest("label")!.hidden = false;
  }
  const difficulty = () => levels.querySelector<HTMLInputElement>("input:checked")!.value as Difficulty | "player";
  function describeOpponent() {
    describeSeats();
    const human = difficulty() === "player";
    el("mode").textContent = human ? "Multiplayer" : "Practice";
    el("start-label").textContent = human ? "Create room" : "Start war";
    el("difficulty-hint").textContent = {
      easy: "Random recruits and a cautious King.",
      hard: "Planned formations and a King who anticipates your moves.",
      custom: "Uses the opponent configured at server startup.",
      player: "Create a room and share its code with another player.",
    }[difficulty()];
  }
  levels.onchange = describeOpponent;
  const fields = {
    width: stepper(el("width"), "Field width", limits.width),
    height: stepper(el("height"), "Field height", limits.height),
    coast: stepper(el("coast"), "Coast distance", limits.coast),
    obstacles: stepper(el("obstacles"), "Obstacles", limits.obstacles),
  };
  const startingCoins = economyRow("startingCoins", "starting coins");
  const income = economyRow("income", "coins per battle");
  function dropdown(key: keyof typeof timing) {
    const select = el(key) as HTMLSelectElement;
    for (const n of timing[key]) {
      const text = n === 0 ? "Unlimited" : key === "actionMs" ? n + " ms" : n + " seconds";
      select.add(new Option(text, String(n)));
    }
    return select;
  }
  const deploy = dropdown("deploySeconds");
  const orders = dropdown("orderSeconds");
  const speed = dropdown("actionMs");
  function read(): WarSettings {
    return {
      width: fields.width.valueAsNumber, height: fields.height.valueAsNumber,
      coast: fields.coast.valueAsNumber, obstacles: fields.obstacles.valueAsNumber,
      startingCoins: startingCoins.read(), income: income.read(),
      deploySeconds: Number(deploy.value), orderSeconds: Number(orders.value), actionMs: Number(speed.value),
    };
  }
  function reset() {
    seats.querySelector<HTMLInputElement>('input[value="gold"]')!.checked = true;
    const initial = preset.disabled ? levels.querySelector<HTMLInputElement>('input[value="easy"]')! : preset;
    initial.checked = true;
    describeOpponent();
    for (const key of Object.keys(fields) as (keyof typeof fields)[]) fields[key].value = String(DEFAULT_SETTINGS[key]);
    startingCoins.reset();
    income.reset();
    deploy.value = String(DEFAULT_SETTINGS.deploySeconds);
    orders.value = String(DEFAULT_SETTINGS.orderSeconds);
    speed.value = String(DEFAULT_SETTINGS.actionMs);
    el("setup-error").textContent = "";
    preview(DEFAULT_SETTINGS);
  }
  reset();
  el("defaults").onclick = reset;
  form.oninput = () => {
    el("setup-error").textContent = "";
    const settings = read();
    if (isWarSettings(settings)) preview(settings);
  };
  form.onsubmit = event => {
    event.preventDefault();
    const settings = read();
    if (!isWarSettings(settings)) return;
    const opponent = difficulty();
    if (opponent === "player") host(settings, playerSide());
    else start({ settings, difficulty: opponent, playerSide: playerSide() });
  };
}
