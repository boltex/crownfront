import type { Replay } from "../shared/replay.js";
import { readReplay } from "./read-replay.js";
import { gameRequest } from "./access.js";

const el = (id: string) => document.getElementById(id)!;

export async function requestReplay(key: string, button: HTMLButtonElement, watch?: (war: Replay) => void) {
  button.disabled = true;
  el("alert").textContent = "";
  try {
    const response = await gameRequest("/api/replay", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }),
    });
    if (!response.ok) {
      const message = response.status === 404 ? "This recording is no longer available."
        : response.status === 413 ? "This war exceeds the replay file size limit."
        : response.status === 429 || response.status === 503 ? "Downloads are busy. Please try again shortly."
        : "Could not download the replay. Try again.";
      if (button.isConnected) el("alert").textContent = message;
      return;
    }
    const file = await response.blob();
    if (watch) {
      const replay = await readReplay(file);
      if (button.isConnected) watch(replay);
      return;
    }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(file);
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(":", "").replace("T", "-");
    link.download = "Crownfront-" + stamp + ".cfr";
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
  } catch (error) {
    if (button.isConnected) el("alert").textContent = error instanceof Error && !(error instanceof TypeError)
      ? error.message : "Could not load the replay. Check your connection.";
  } finally {
    button.disabled = false;
  }
}

const count = (n: number, label: string) => n.toLocaleString() + " " + label + (n === 1 ? "" : "s");

export function playerLabel({ name, difficulty }: Replay["players"]["gold"]) {
  return difficulty && difficulty !== "custom" ? (difficulty === "hard" ? "Hard AI" : "Easy AI") : name;
}

export function outcome({ winner, reason }: Replay["end"]["result"]) {
  const winningSide = winner === "gold" ? "Gold" : "Red";
  return {
    draw: "Draw · Both kings fell",
    stalemate: winner ? winningSide + " wins on territory · Stalemate" : "Draw · Stalemate",
    sea: winningSide + " wins at the sea", regicide: winningSide + " wins by regicide",
    capture: winningSide + " wins by capture", forfeit: winningSide + " wins by forfeit",
    withdrawal: winningSide + " wins by withdrawal",
  }[reason];
}

// Display only text from a local file. Keep results folded to avoid spoiling
// the outcome, and never apply imported settings to the next live game.
function summarize(war: Replay) {
  const { settings, players, end, turns } = war;
  el("file-title").textContent = war.name;
  el("file-status").textContent = new Date(war.startedAt).toLocaleString() +
    " · " + settings.width + " × " + settings.height + " field";
  for (const side of ["gold", "red"] as const) {
    el("file-" + side).textContent = playerLabel(players[side]);
  }
  const actions = turns.reduce((sum, t) => sum + t.events.length, 0);
  el("file-stats").textContent = [count(end.board.round, "battle"), count(turns.length, "turn"), count(actions, "event")].join(" · ");
  el("file-version").textContent = (war.mode === "practice" ? "Practice" : "Multiplayer") +
    " · Crownfront " + war.gameVersion + " · Replay v" + war.formatVersion;
  el("file-outcome").textContent = outcome(end.result);
  const list = el("file-battles");
  list.replaceChildren();
  function battle(round: number, length: number, result: string) {
    const row = document.createElement("li");
    const note = document.createElement("span");
    note.textContent = result;
    row.append("Battle " + round + " · " + count(length, "turn"), note);
    list.append(row);
  }
  for (const { start, withdrawal } of turns) {
    if (!withdrawal) continue;
    const gain = withdrawal.board.front - start.front;
    battle(start.round, start.turn, (gain > 0 ? "Gold" : "Red") + " +" + Math.abs(gain));
  }
  if (turns.at(-1)?.withdrawal?.board.round !== end.board.round) {
    battle(end.board.round, end.board.turn - 1, end.duringDeployment ? "Deployment" : "Final battle");
  }
  (el("file-results") as HTMLDetailsElement).open = false;
  el("file-summary").hidden = false;
  el("watch-file").hidden = false;
}

export function setupReplayFiles(watch: (war: Replay) => void) {
  const dialog = el("file-dialog") as HTMLDialogElement;
  const picker = el("replay-file") as HTMLInputElement;
  const open = el("open-replay");
  const choose = el("choose-replay") as HTMLButtonElement;
  let imported: Replay | undefined;
  el("watch-file").onclick = () => {
    if (!imported || choose.disabled) return;
    dialog.close();
    watch(imported);
  };
  open.onclick = () => {
    if (!imported) return picker.click();
    summarize(imported);
    dialog.showModal();
  };
  choose.onclick = () => picker.click();
  picker.onchange = async () => {
    const file = picker.files?.[0];
    if (!file || choose.disabled) return;
    picker.value = "";
    choose.disabled = true;
    open.setAttribute("aria-busy", "true");
    el("file-summary").hidden = true;
    el("watch-file").hidden = true;
    el("file-title").textContent = "Reading replay…";
    el("file-status").textContent = "";
    if (!dialog.open) dialog.showModal();
    try {
      imported = await readReplay(file);
      summarize(imported);
      open.querySelector("span")!.textContent = "Replay summary";
    } catch (error) {
      el("file-title").textContent = "Unable to import";
      el("file-status").textContent = error instanceof Error ? error.message : "Choose a Crownfront .cfr file.";
    } finally {
      choose.disabled = false;
      open.removeAttribute("aria-busy");
    }
  };
}
