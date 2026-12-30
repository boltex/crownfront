import type { Replay, ReplayBoard } from "../shared/replay.js";
import type { BattleSounds } from "./audio.js";
import { animateEvent, describe, eventDuration, title } from "./playback.js";
import { outcome, playerLabel } from "./replay-files.js";
import { ReplayTimeline } from "./timeline.js";

const el = (id: string) => document.getElementById(id)!;
const button = (id: string) => el(id) as HTMLButtonElement;
const select = (id: string) => el(id) as HTMLSelectElement;
const pad = (n: number) => String(n).padStart(2, "0");

function rest(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

// The viewer owns its playback clock. It never sends a command or waits for
// a live deadline. Each new seek cancels any animation at the old position.
export function openViewer(war: Replay, sounds: BattleSounds, paint: (board: ReplayBoard) => void, exit: () => void) {
  const timeline = new ReplayTimeline(war);
  const seek = el("seek") as HTMLInputElement;
  const play = button("play-war");
  const battles = select("battle-list");
  const speed = select("speed");
  const log = el("viewer-log");
  const note = el("viewer-note");
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let position = 0;
  let clock: AbortController | undefined;
  let currentBattle = 0;

  el("viewer-name").textContent = war.name;
  for (const side of ["gold", "red"] as const) el(side + "-seat").textContent = playerLabel(war.players[side]);
  seek.max = String(timeline.last);
  seek.disabled = play.disabled = !timeline.last;
  battles.replaceChildren();
  el("chapters").replaceChildren();
  timeline.battles.forEach((start, i) => {
    battles.add(new Option("Battle " + (i + 1) + " of " + timeline.battles.length, String(start)));
    if (!i) return;
    const tick = document.createElement("i");
    tick.style.left = start / timeline.last * 100 + "%";
    el("chapters").append(tick);
  });

  function updatePlay() {
    const label = clock ? "Pause" : position === timeline.last ? "Play again" : "Play";
    play.setAttribute("aria-label", label);
    play.title = label + " · Space";
    play.querySelector("use")!.setAttribute("href", "/icons.svg#" + (clock ? "pause" : "replay"));
  }

  function draw() {
    const { turn, action, index } = timeline.locate(position);
    const frame = timeline.frame(position);
    paint(frame);
    currentBattle = frame.round - 1;
    battles.selectedIndex = currentBattle;
    button("back-battle").disabled = currentBattle === 0;
    button("next-battle").disabled = currentBattle === timeline.battles.length - 1;
    button("back-turn").disabled = index === 0;
    button("next-turn").disabled = index >= timeline.starts.length - 1;
    button("back-action").disabled = position === 0;
    button("next-action").disabled = position === timeline.last;
    seek.value = String(position);
    seek.style.setProperty("--progress", position / (timeline.last || 1) * 100 + "%");
    const heading = turn ? "Turn " + pad(turn.start.turn) : war.end.duringDeployment ? "Deployment" : "War ended";
    const progress = turn ? "Action " + action + " / " + turn.events.length : "Forfeit";
    seek.setAttribute("aria-valuetext", "Battle " + frame.round + ", " + heading + ", " + progress);
    el("viewer-turn").textContent = heading;
    el("viewer-action").textContent = progress;
    const ended = position === timeline.last;
    note.classList.toggle("decisive", ended || !!turn?.withdrawal && action === turn.events.length);
    note.textContent = ended ? outcome(war.end.result)
      : turn?.withdrawal && action === turn.events.length ? title(turn.withdrawal.result.winner!) + " wins the battle"
      : turn && action ? describe(turn.events[action - 1]!)
      : (frame.turn === 1 ? "Armies deployed. " : "") + title(frame.first) + " acts first.";
    log.replaceChildren();
    if (turn) {
      for (let i = 0; i < action; i++) {
        const row = document.createElement("li");
        row.textContent = describe(turn.events[i]!);
        log.append(row);
      }
    }
    log.scrollTop = log.scrollHeight;
    updatePlay();
  }

  function stop() {
    clock?.abort();
    clock = undefined;
    sounds.stop();
    updatePlay();
  }

  function jump(frame: number | undefined) {
    if (frame === undefined) return;
    stop();
    position = frame;
    draw();
  }

  async function run(signal: AbortSignal) {
    while (!signal.aborted && position < timeline.last) {
      const { turn, action } = timeline.locate(position);
      const rate = Number(speed.value);
      const event = turn?.events[action];
      if (turn && !action && turn.start.turn === 1) {
        await rest(1200 / rate, signal);
        if (signal.aborted) return;
      }
      if (event) {
        const ms = eventDuration(event, false, war.settings.actionMs) / rate;
        sounds.play(event, ms);
        await animateEvent(event, signal, ms);
      } else if (turn?.withdrawal) {
        await rest(1500 / rate, signal);
      }
      if (signal.aborted) return;
      position++;
      if (position === timeline.last) clock = undefined;
      draw();
    }
  }

  function toggle() {
    if (clock) return stop();
    if (!timeline.last) return;
    if (position === timeline.last) jump(0);
    sounds.unlock();
    clock = new AbortController();
    updatePlay();
    const { signal } = clock;
    void run(signal).catch(() => {
      if (signal.aborted) return;
      stop();
      el("paths").replaceChildren();
      el("pieces").replaceChildren();
      draw();
      note.textContent = "This action could not be shown. Step forward or choose another turn.";
    });
  }

  const step = (delta: -1 | 1) => jump(timeline.step(position, delta));
  const turn = (delta: number) => jump(timeline.starts[timeline.locate(position).index + delta]);
  const battle = (delta: number) => jump(timeline.battles[currentBattle + delta]);
  play.addEventListener("click", toggle, options);
  seek.addEventListener("input", () => jump(seek.valueAsNumber), options);
  battles.addEventListener("change", () => jump(Number(battles.value)), options);
  button("back-turn").addEventListener("click", () => turn(-1), options);
  button("next-turn").addEventListener("click", () => turn(1), options);
  button("back-action").addEventListener("click", () => step(-1), options);
  button("next-action").addEventListener("click", () => step(1), options);
  button("back-battle").addEventListener("click", () => battle(-1), options);
  button("next-battle").addEventListener("click", () => battle(1), options);
  document.addEventListener("visibilitychange", () => { if (document.hidden) stop(); }, options);
  button("help").addEventListener("click", stop, options);
  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || document.querySelector("dialog[open]")) return;
    if (e.target instanceof HTMLSelectElement) return;
    if (e.key === " ") { if (!e.repeat) toggle(); }
    else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const direction = e.key === "ArrowRight" ? 1 : -1;
      if (e.shiftKey) turn(direction);
      else step(direction);
    } else if (e.key === "Home") jump(0);
    else if (e.key === "End") jump(timeline.last);
    else if (e.key === "Escape") exit();
    else return;
    e.preventDefault();
  }, options);
  draw();
  play.focus({ preventScroll: true });
  if (timeline.last) toggle();
  return () => {
    listeners.abort();
    stop();
    log.replaceChildren();
    battles.replaceChildren();
    el("chapters").replaceChildren();
  };
}
