import { other, owner, same, shatters, square } from "../shared/board.js";
import type { Event, LightningArc, Piece } from "../shared/board.js";
import { DEFAULT_SETTINGS } from "../shared/settings.js";
import { SHIFT_MS } from "../shared/protocol.js";
import type { VisibleUnit } from "../shared/protocol.js";

export const title = (value: string) => value[0]!.toUpperCase() + value.slice(1);

// Pause between complete actions so the board and its report always agree.
export class PlaybackGate {
  paused = false;
  private waiting?: (proceed: boolean) => void;

  pause() {
    this.paused = true;
  }

  resume() {
    this.paused = false;
    this.waiting?.(true);
  }

  step() {
    if (this.paused) this.waiting?.(true);
  }

  wait(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return Promise.resolve(false);
    if (!this.paused) return Promise.resolve(true);
    return new Promise(resolve => {
      const finish = (proceed: boolean) => {
        signal.removeEventListener("abort", abort);
        this.waiting = undefined;
        resolve(proceed);
      };
      const abort = () => finish(false);
      this.waiting = finish;
      signal.addEventListener("abort", abort, { once: true });
    });
  }
}

export function describe(event: Event) {
  if (event.kind === "impact") {
    const where = event.offField ? "beyond the field" : "at " + square(event.center);
    const victims = event.hits.map(({ target, lethal }) => square(target) +
      (lethal ? shatters(target) ? " (shattered)" : " (slain)" : ""));
    return "A boulder landed " + where + (victims.length ? ", hitting " + victims.join(", ") : "") + ".";
  }
  if (event.kind === "shift") {
    const distance = Math.abs(event.gain);
    let text = (event.gain > 0 ? "Gold" : "Red") + " took " + distance + (distance === 1 ? " square." : " squares.");
    for (const u of event.banked) text += " " + title(u.role) + " " + square(u) + " joined the reserve.";
    for (const u of event.lost) text += " " + title(u.role) + " " + square(u) + (shatters(u) ? " shattered." : " was lost.");
    return text;
  }
  const name = event.actor.role === "king" && event.actor.possessed
    ? "Possessed " + title(owner(event.actor)) + " king " + square(event.actor)
    : title(event.actor.side) + " " + event.actor.role + " " + square(event.actor);
  switch (event.kind) {
    case "launch": return name + " launched a boulder toward " + square(event.center) + ".";
    case "reload": return name + " wound the winch.";
    case "kingFall": return "The " + title(owner(event.actor)) + " king fell at " + square(event.actor) + ".";
    case "capture": return title(event.actor.side) + " captured the " + title(owner(event.actor)) +
      " king at " + square(event.actor) + ".";
    case "move": return name + " → " + square(event.to);
    case "touch": return name + (same(event.actor, event.to) ? "" : " → " + square(event.to)) +
      " touched the " + event.target.role + " at " + square(event.target) + ".";
    case "possess": return name + " possessed the " + event.target.role + " at " + square(event.target) + ".";
    case "eject": return "A Ghost left the " + event.actor.role + " at " + square(event.actor) +
      (event.banked ? " and returned to reserve." : " and emerged at " + square(event.ghost) + ".");
    case "charge":
    case "cooldown": return name + (event.kind === "charge" ? " charged" : " cooled down") +
      (same(event.actor, event.to) ? "." : " → " + square(event.to));
    case "polymorph": return name + " exchanged the forms of the " + event.ally.role + " at " +
      square(event.ally) + " and the " + event.enemy.role + " at " + square(event.enemy) + ".";
    case "hold": return name + (event.actor.role === "flagbearer" ? " raised the standard." : " held.");
    case "withdraw": return name + " left the field.";
    case "cast": return name + " cast on " + square(event.target) + ".";
    case "sleep": return name + " put the " + event.target.role + " at " + square(event.target) + " to sleep.";
    case "wake": return name + (event.cause === "polymorph"
      ? " woke up as its form changed." : " missed an action and woke up.");
    case "raise": return name + " raised a skeleton at " + square(event.target) + ".";
    case "revive": return name + " revived the " + event.target.role + " at " + square(event.target) + ".";
    case "devour": return name + " devoured a body at " + square(event.target) + ".";
    case "loot": return name + " banked a coin found at " + square(event.body) + ".";
    case "steal": return name + " stole a coin from the " + title(event.king.side) + " king.";
    case "convert": return name + " turned the " + event.target.role + " at " + square(event.target) + " into a zombie.";
    case "transform": return name + " became a " + title(event.role) + ".";
    case "blast":
    case "sweep":
    case "lightning": {
      const targets = event.hits.map(({ target, lethal }) =>
        (target.side === event.actor.side ? "ally " : "") + square(target) +
        (!lethal ? "" : shatters(target) ? " (shattered)" : " (slain)")).join(", ");
      if (event.kind === "blast") return name + " blasted " + targets + " with fire and lightning.";
      return event.kind === "sweep" ? name + " swept " + targets + "." : name + " struck " + targets + " with lightning.";
    }
    case "heal": return name + (event.actor.role === "shaman" ? " shared life with " : " healed ") + square(event.target) + ".";
    case "equip": return name + " armed the " + event.target.role + " at " + square(event.target) + ".";
    case "hit": {
      if (event.pushedTo) {
        return name + " struck the " + event.target.role + " at " + square(event.target) +
          " and shoved it to " + square(event.pushedTo) + ".";
      }
      if (event.actor.role === "amazon") {
        return name + " threw a javelin at the " + event.target.role + " at " + square(event.target) +
          (event.lethal ? (shatters(event.target) ? " and shattered it." : " and slew it.") : ".");
      }
      const verb = !event.lethal ? "struck" : shatters(event.target) ? "shattered" : "slew";
      return name + " " + verb + " " + event.target.role + " " + square(event.target) + ".";
    }
  }
}

// A replay only changes the visible position. No browser-side targeting or hit calculation.
export function afterEvent(units: VisibleUnit[], event: Event): VisibleUnit[] {
  if (event.kind === "shift") {
    const gone = new Set([...event.banked, ...event.lost].map(u => u.id));
    return units.filter(u => !gone.has(u.id)).map(u => ({ ...u, x: u.x - event.gain }));
  }
  if (event.kind === "withdraw" || event.kind === "capture") return units.filter(u => u.id !== event.actor.id);
  if (event.kind === "possess") {
    return units.filter(u => u.id !== event.actor.id).map(u => u.id === event.target.id
      ? { ...u, side: event.actor.side, possessed: true } : u);
  }
  if (event.kind === "eject") {
    const freed = units.map<VisibleUnit>(u => {
      if (u.id !== event.actor.id) return u;
      const { possessed, ...host } = u;
      return { ...host, side: other(u.side) };
    });
    return event.banked ? freed : [...freed, event.ghost];
  }
  if (event.kind === "sleep") return units.map(u => u.id === event.target.id ? { ...u, asleep: true } : u);
  if (event.kind === "wake") return units.map(u => {
    if (u.id !== event.actor.id) return u;
    const { asleep, ...awake } = u;
    return awake;
  });
  if ("to" in event) return units.map(u => u.id === event.actor.id ? { ...u, ...event.to } : u);
  if (event.kind === "polymorph") return units.map(u => {
    if (u.id === event.ally.id) return { ...u, role: event.enemy.role };
    if (u.id === event.enemy.id) return { ...u, role: event.ally.role };
    return u;
  });
  if (event.kind === "transform") return units.map(u => u.id === event.actor.id ? { ...u, role: event.role } : u);
  if (event.kind === "raise") return [...units, { ...event.target, source: "raised" }];
  if (event.kind === "revive") return [...units, { ...event.target, source: "revived" }];
  if (event.kind === "convert") {
    return [...units.filter(u => u.id !== event.target.id), { ...event.zombie, source: "converted" }];
  }
  if ("hits" in event) {
    const killed = new Set(event.hits.filter(h => h.lethal).map(h => h.target.id));
    return units.filter(u => !killed.has(u.id));
  }
  if (event.kind === "hit") {
    if (event.lethal) return units.filter(u => u.id !== event.target.id);
    const to = event.pushedTo;
    if (to) return units.map(u => u.id === event.target.id ? { ...u, ...to } : u);
  }
  return units;
}

const token = (piece: Piece) => document.getElementById("piece-" + piece.id)!;
const translate = (x: number, y: number) => "translate(" + x * 100 + "%," + y * 100 + "%)";

// Replay the actual forks recorded at impact, including links that died in the cast.
function bolt({ from, target }: LightningArc, index: number) {
  const dx = (target.x - from.x) * 100;
  const dy = (target.y - from.y) * 100;
  const length = Math.hypot(dx, dy);
  const angle = Math.atan2(dy, dx) * 180 / Math.PI;
  const path = `M${index === 0 ? 24 : 0} 0L${length * .4} -10 ${length * .35} 6 ${length * .68} -7 ${length * .6} 10 ${length} 0`;
  return `<g transform="translate(${from.x * 100 + 50} ${from.y * 100 + 50}) rotate(${angle})">
    <path d="${path}" stroke="#253d91" stroke-width="12"/>
    <path d="${path}" stroke="#7deaff" stroke-width="8"/>
    <path d="${path}" stroke="white" stroke-width="3"/>
    <path transform="translate(${length} 0)" fill="white" stroke="#59cfff" stroke-width="3"
      d="M0 -26L5 -6 21 -12 9 0 20 12 4 6 0 26 -5 6 -21 12 -9 0 -20 -12 -4 -6Z"/>
  </g>`;
}

export function eventDuration(event: Event, replay: boolean, actionMs = DEFAULT_SETTINGS.actionMs) {
  if (event.kind === "shift") return SHIFT_MS;
  return actionMs * (replay ? 2 : 1) * (event.kind === "kingFall" || event.kind === "capture" ? 2 : 1);
}

const boulder = `<path d="M-21 -9L-9 -22 10 -20 22 -5 18 12 4 22 -15 16 -23 4Z" fill="#5a5045" stroke="#281e19" stroke-width="4"/>
  <path d="M-18 -8L-7 -19 9 -17 14 -10 -5 -6 -15 6Z" fill="#b9ab93"/>
  <path d="M-11 14L4 6 17 -5 15 10 4 18Z" fill="#392e28"/>`;

export async function animateEvent(event: Event, signal: AbortSignal, duration: number) {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const animations: Animation[] = [];
  const paths = document.getElementById("paths")!;
  function animate(element: Element, frames: Keyframe[], span = duration, delay = 0) {
    const animation = element.animate(frames, { duration: span, delay, easing: "ease-in-out", fill: "forwards" });
    animations.push(animation);
  }
  if (event.kind === "impact") {
    // The launcher may no longer exist. The landing uses only the world
    // square and the occupants recorded after both king orders.
    paths.innerHTML = `<g transform="translate(${event.center.x * 100 + 50} ${event.center.y * 100 + 50})">
      <g class="shock">
        <circle r="125" fill="none" stroke="#fff2c6" stroke-width="10" stroke-dasharray="42 9 16 3"/>
        ${Array.from({ length: 12 }, (_, i) => `<path transform="rotate(${i * 30})" fill="#59422f" stroke="#ffe3ad"
          stroke-width="2" d="M-7 -80L0 -${i % 2 ? 112 : 138} 8 -96 3 -85Z"/>`).join("")}
      </g><g class="stone">${boulder}</g></g>`;
    if (!reduced) {
      animate(paths.querySelector(".stone")!, [
        { transform: "translateY(-200px) scale(2) rotate(-90deg)", opacity: 0 },
        { opacity: 1, offset: .15 }, { transform: "translateY(0) scale(1.35)", offset: .48 },
        { transform: "scale(1.5,.85)", offset: .55 }, { opacity: 0, transform: "scale(.75)" },
      ]);
      animate(paths.querySelector(".shock")!, [
        { opacity: 0, transform: "scale(.12)" }, { opacity: 0, transform: "scale(.12)", offset: .44 },
        { opacity: 1, transform: "scale(.85)", offset: .66 }, { opacity: 0, transform: "scale(1.1)" },
      ]);
    }
    for (const { target, lethal } of event.hits) {
      animate(token(target), [{ filter: "brightness(1)" }, { filter: "brightness(1.8)" },
        { filter: "brightness(1)", opacity: lethal ? 0 : 1 }], duration * .55, duration * .45);
    }
  } else if (event.kind === "capture") {
    // A spectral gate closes on the intact crown at the captor's rear edge.
    const { x, y } = event.actor;
    const colour = owner(event.actor) === "gold" ? "#ffdb62" : "#ff6c64";
    paths.innerHTML = `<rect width="100%" height="100%" fill="#071b22" opacity=".55"/>
      <g transform="translate(${x * 100 + 50} ${y * 100 + 50})">
        <rect x="-46" y="-46" width="92" height="92" rx="17" fill="#0b2630" stroke="#84f4e2" stroke-width="4"/>
        <use href="/icons.svg#king" x="-37" y="-37" width="74" height="74" color="${colour}"/>
        <g class="gate" stroke="#8cfff2" stroke-linecap="round">
          ${[-30,-10,10,30].map(dx => `<path d="M${dx} -40V40" stroke-width="5"/>`).join("")}
          <path d="M-41 13H41" stroke-width="8"/>
          <circle cy="13" r="14" fill="#0b2630" stroke-width="3"/>
          <path d="M0 9V18" stroke-width="6"/>
        </g>
      </g>`;
    animate(paths, [{ opacity: 0 }, { opacity: 1, offset: .15 }, { opacity: 1, offset: .85 }, { opacity: 0 }]);
    if (!reduced) animate(paths.querySelector(".gate")!, [
      { opacity: 0, transform: "translateY(-90px)" }, { opacity: 1, transform: "translateY(0)", offset: .55 },
      { transform: "translateY(-6px)", offset: .61 }, { transform: "translateY(0)", offset: .68 },
      { transform: "translateY(0)" },
    ]);
  } else if (event.kind === "kingFall") {
    // The attack has already removed the token. Centre the broken crown on
    // the fatal square, even if another piece will occupy it next.
    const { x, y } = event.actor;
    const accent = owner(event.actor) === "gold" ? "#ffc14f" : "#ff6254";
    paths.innerHTML = `<rect width="100%" height="100%" fill="#130d1c" opacity=".48"/>
      <g transform="translate(${x * 100 + 50} ${y * 100 + 50})">
        <circle r="44" stroke="${accent}" stroke-width="4" fill="#211522"/>
        <circle r="48" stroke="#ffe5a0" stroke-width="2" fill="none" stroke-dasharray="2 5"/>
        <g class="rays" stroke="#fff1b8" stroke-width="3" stroke-linecap="round">
          ${Array.from({ length: 12 }, (_, i) =>
            `<path transform="rotate(${i * 30})" d="M0 -37V-${i % 2 ? 46 : 54}"/>`).join("")}
        </g>
        <g stroke="#442113" stroke-width="2" stroke-linejoin="round" fill="#ffce54">
          <g class="half" transform="translate(-4 0)">
            <path d="M-25 18L-33 -14 -14 -4 0 -25 -5 -4 1 1 -8 9 -5 18Z"/>
            <circle cx="-33" cy="-15" r="4"/><circle cx="0" cy="-25" r="4"/>
            <path d="M-26 10H-10" stroke="#fff7c5" stroke-width="4"/>
          </g>
          <g class="half" transform="translate(4 0)">
            <path d="M-2 18L-5 10 5 1 -1 -5 3 -21 14 -4 33 -14 25 18Z"/>
            <circle cx="33" cy="-15" r="4"/>
            <path d="M0 10H26" stroke="#fff7c5" stroke-width="4"/>
          </g>
        </g>
      </g>`;
    animate(paths, [{ opacity: 0 }, { opacity: 1, offset: .12 }, { opacity: 1, offset: .8 }, { opacity: 0 }]);
    if (!reduced) {
      animate(paths.querySelector(".rays")!, [
        { opacity: 0, transform: "scale(.5)" }, { opacity: 1, transform: "scale(1)", offset: .35 },
        { opacity: 0, transform: "scale(2.2)" },
      ]);
      for (const [index, half] of [...paths.querySelectorAll(".half")].entries()) {
        const dir = index === 0 ? -1 : 1;
        animate(half, [
          { transform: "scale(.6)" }, { transform: "scale(1.1)", offset: .24 },
          { transform: "scale(1)", offset: .38 },
          { transform: `translate(${dir * 7}px,-6px) rotate(${dir * 12}deg)`, offset: .57 },
          { transform: `translate(${dir * 20}px,32px) rotate(${dir * 45}deg)`, opacity: 0 },
        ]);
      }
    }
  } else if (event.kind === "shift") {
    const layer = document.getElementById("pieces")!;
    for (const p of layer.children) {
      animate(p, reduced ? [{ opacity: 1 }, { opacity: .55 }] :
        [{ transform: "none" }, { transform: translate(-event.gain, 0) }]);
    }
  } else {
    const actor = token(event.actor);
    actor.classList.add("acting");
    const move = "to" in event || event.kind === "withdraw";
    if (event.kind === "possess" && !reduced) {
      const flight = translate(event.target.x - event.actor.x, event.target.y - event.actor.y);
      animate(actor, [{ transform: "none" }, { transform: flight + " scale(.5)", opacity: .85, offset: .75 },
        { transform: flight + " scale(.1)", opacity: 0 }]);
    } else if (event.kind === "wake" && !reduced) {
      animate(actor, [{ transform: "none" }, { transform: "translateY(6%) scale(.92)" },
        { transform: "none" }]);
    } else if (move && !reduced) {
      const dx = "to" in event ? event.to.x - event.actor.x : event.actor.x === 0 ? -1 : 1;
      const dy = "to" in event ? event.to.y - event.actor.y : 0;
      animate(actor, [{ transform: "none" }, { transform: translate(dx / 2, dy / 2) + " scale(1.13)" },
        { transform: translate(dx, dy) }]);
    } else {
      animate(actor, reduced ? [{ opacity: .8 }, { opacity: 1 }] :
        [{ transform: "none" }, { transform: "scale(1.15)" }, { transform: "none" }]);
    }
    if (event.kind === "move" && event.actor.role === "ghost" && !reduced) {
      animate(actor, [{ opacity: 1 }, { opacity: .35, filter: "drop-shadow(0 0 10px #93ffe4)" }, { opacity: 1 }]);
    }
    if (event.actor.role === "flagbearer" && (event.kind === "move" || event.kind === "hold") && !reduced) {
      animate(actor.querySelector("svg")!, [
        { transform: "rotate(0)" }, { transform: "rotate(-18deg) scale(1.2)" },
        { transform: "rotate(12deg)" }, { transform: "rotate(0)" },
      ]);
    }
    if (event.kind === "launch") {
      const dx = (event.center.x - event.actor.x) * 100;
      const dy = (event.center.y - event.actor.y) * 100;
      paths.innerHTML = `<g transform="translate(${event.actor.x * 100 + 50} ${event.actor.y * 100 + 50})">
        <g class="stone">${boulder}</g>
      </g>`;
      if (!reduced) {
        // Show the ascent only. The stone stays aloft through the next orders.
        animate(paths.querySelector(".stone")!, Array.from({ length: 9 }, (_, i) => {
          const t = i / 16;
          return { transform: `translate(${dx * t}px,${dy * t - 300 * t * (1-t)}px) scale(${1 + t}) rotate(${i * 14}deg)`,
            opacity: Math.min(1, (8 - i) / 3) };
        }));
      }
    } else if (event.kind === "reload") {
      paths.innerHTML = `<g transform="translate(${event.actor.x * 100 + 50} ${event.actor.y * 100 + 50})">
        <circle r="43" stroke="#59331a" stroke-width="9" fill="none"/>
        <circle r="43" stroke="#ffd578" stroke-width="7" stroke-dasharray="14 8.5" fill="none"/>
      </g>`;
      if (!reduced) animate(paths.querySelector("circle:last-child")!, [{ transform: "rotate(0)" }, { transform: "rotate(90deg)" }]);
    } else if (event.kind === "touch" || event.kind === "possess" || event.kind === "eject") {
      const from = event.kind === "touch" && !reduced ? event.to : event.actor;
      const to = event.kind === "eject" ? (event.banked ? event.actor : event.ghost) : event.target;
      const dx = (to.x - from.x) * 100;
      const dy = (to.y - from.y) * 100;
      const start = event.kind === "touch" ? .45 : 0;
      paths.innerHTML = `<g transform="translate(${from.x * 100 + 50} ${from.y * 100 + 50})">
        <path d="M0 0 Q${dx / 2 + 16} ${dy / 2 - 22} ${dx} ${dy}" fill="none"
          stroke="#93ffe4" stroke-width="6" stroke-dasharray="9 5"/>
        <circle cx="${dx}" cy="${dy}" r="42" stroke="#93ffe4" stroke-width="5" fill="none"/>
        <g transform="translate(${dx} ${dy})"><g>
          <circle r="26" fill="#103e43" stroke="#93ffe4" stroke-width="2"/>
          <use href="/icons.svg#ghost" x="-21" y="-21" width="42" height="42" color="#93ffe4"/>
        </g></g></g>`;
      if (!reduced) {
        animate(paths.firstElementChild!, [{ opacity: 0 }, { opacity: 0, offset: start },
          { opacity: 1, offset: .68 }, { opacity: .85 }]);
        animate(paths.querySelector("g g g")!, [
          { transform: `translate(${-dx}px,${-dy}px) scale(.3)` }, { transform: "none" },
        ], duration * (.9 - start), duration * start);
      }
    } else if (event.kind === "charge" || event.kind === "cooldown") {
      // The four sparks travel with the token even on a diagonal step.
      const charging = event.kind === "charge";
      const color = charging ? "#ffbaff" : "#98e9ff";
      const x = event.actor.x * 100 + 50;
      const y = event.actor.y * 100 + 50;
      paths.innerHTML = `<g transform="translate(${x} ${y})">
        <g stroke="#432453" stroke-width="2.5" fill="${color}">
          <circle r="42" stroke="${color}" stroke-width="3" fill="none" stroke-dasharray="52 14"/>
          ${[0,90,180,270].map(angle => `<path transform="rotate(${angle})"
            d="M0 -56 4 -45 14 -42 4 -39 0 -28 -4 -39 -14 -42 -4 -45Z"/>`).join("")}
        </g></g>`;
      if (!reduced) {
        animate(paths.firstElementChild!, [
          { transform: `translate(${x}px,${y}px)` },
          { transform: `translate(${event.to.x * 100 + 50}px,${event.to.y * 100 + 50}px)` },
        ]);
        const sparks = [
          { opacity: 0, transform: "rotate(-60deg) scale(1.3)" },
          { opacity: 1, transform: "rotate(0deg) scale(1)", offset: .5 },
          { opacity: 0, transform: "rotate(60deg) scale(.25)" },
        ];
        animate(paths.querySelector("g g")!, charging ? sparks : sparks.reverse());
      }
    } else if (event.kind === "polymorph") {
      // Send the two glyphs along opposite arcs. Both team tokens stay in place.
      const arcs = [event.ally, event.enemy].map((from, i) => {
        const to = i === 0 ? event.enemy : event.ally;
        const dx = (to.x - from.x) * 100;
        const dy = (to.y - from.y) * 100;
        const bend = 54 / Math.hypot(dx, dy);
        const curve = `M0 0 Q${dx / 2 - dy * bend} ${dy / 2 + dx * bend} ${dx} ${dy}`;
        const origin = `translate(${from.x * 100 + 50} ${from.y * 100 + 50})`;
        const trail = `<g transform="${origin}">
          <path d="${curve}" stroke="#45225c" stroke-width="8" fill="none"/>
          <path d="${curve}" stroke="#f7baff" stroke-width="4" fill="none"/>
        </g>`;
        const glyph = `<g transform="${origin}">
          <g style="offset-path:path('${curve}');offset-rotate:0deg">
            <circle r="32" fill="#49255f" stroke="#ffcbff" stroke-width="4"/>
            <use href="/icons.svg#${from.role}" x="-24" y="-24" width="48" height="48" color="#fff5ff"/>
          </g></g>`;
        return { trail, glyph };
      });
      paths.innerHTML = arcs.map(a => a.trail).join("") + arcs.map(a => a.glyph).join("");
      for (const glyph of paths.querySelectorAll("g g")) {
        animate(glyph, reduced ? [{ offsetDistance: "100%" }, { offsetDistance: "100%" }] : [
          { offsetDistance: "0%" }, { offsetDistance: "100%", offset: .8 }, { offsetDistance: "100%" },
        ]);
      }
    } else if (event.kind === "wake") {
      const x = event.actor.x * 100 + 50;
      const y = event.actor.y * 100 + 50;
      paths.innerHTML = `<g transform="translate(${x} ${y})">
        <path fill="#f1eaff" stroke="#3a265b" stroke-width="3" stroke-linejoin="round"
          d="M-28 -8H4V0L-14 16H4V25H-28V17L-10 1H-28ZM6 -23H28V-16L17 -5H28V2H6V-5L17 -16H6Z"/>
        </g>`;
      if (!reduced) animate(paths.querySelector("path")!, [
        { opacity: 0, transform: "translateY(8px)" }, { opacity: 1, offset: .3 },
        { opacity: 0, transform: "translateY(-24px)" },
      ]);
    } else if (event.kind === "blast") {
      // Draw the full recorded path even when the second square was empty.
      const dx = event.end.x - event.actor.x;
      const dy = event.end.y - event.actor.y;
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      const length = Math.hypot(dx, dy) * 100;
      paths.innerHTML = `<g transform="translate(${event.actor.x * 100 + 50} ${event.actor.y * 100 + 50}) rotate(${angle})">
        <g><g transform="translate(24 0) scale(${(length - 24) / 180} 1)">
          <path d="M0 0Q36 -23 79 -12L57 -27Q105 -24 132 -12L123 -25Q179 -23 189 0Q170 31 110 24L131 12Q83 27 45 17L67 10Z"
            fill="#fa5421" stroke="#952507" stroke-width="3"/>
          <path d="M0 0L69 -6 58 -14 136 -4 120 -15Q163 -17 184 0Q168 18 95 13L108 7Z" fill="#ffca46"/>
          <path d="M0 0L55 -5 46 5 113 -8 102 6 180 0" fill="none" stroke="#fffce2" stroke-width="5"/>
        </g></g>
        <path transform="translate(${length} 0)" d="M0 -33L5 -9 20 -17 10 -4 30 0 9 5 19 20 4 9 0 33 -5 10 -21 18 -10 0 -20 -17 -5 -9Z"
          stroke="#126fb4" stroke-width="2" fill="#a7f6ff"/>
      </g>`;
      if (!reduced) {
        animate(paths.querySelector("g g")!, [
          { transform: "scaleX(0)" }, { transform: "scaleX(1)", offset: .65 },
          { transform: "scale(1,.3)", opacity: 0 },
        ]);
        animate(paths.querySelector("g > path[transform]")!, [
          { opacity: 0 }, { opacity: 0, offset: .5 }, { opacity: 1, offset: .7 }, { opacity: 0 },
        ]);
      }
      for (const { target, lethal } of event.hits) {
        const delay = same(target, event.end) ? .5 : .2;
        animate(token(target), [{ filter: "brightness(1)" },
          { filter: "brightness(1.6) drop-shadow(0 0 10px #ff782c)" },
          { filter: "brightness(1)", opacity: lethal ? 0 : 1 }], duration * (1 - delay), duration * delay);
      }
    } else if (event.kind === "lightning") {
      // The opening bolt and its branches share one action, however large the group.
      paths.innerHTML = `<g fill="none" stroke-linejoin="round">${event.hits.map(bolt).join("")}</g>`;
      if (!reduced) {
        for (const [index, branch] of [...paths.firstElementChild!.children].entries()) {
          animate(branch, [
            { opacity: 0 }, { opacity: 0, offset: index === 0 ? .1 : .4 },
            { opacity: 1, offset: index === 0 ? .35 : .6 }, { opacity: 1, offset: .75 }, { opacity: 0 },
          ]);
        }
      }
      for (const hit of event.hits) {
        animate(token(hit.target), [{ filter: "brightness(1)" },
          { filter: "brightness(1.5) drop-shadow(0 0 8px #74ddff)" },
          { filter: "brightness(1)", opacity: hit.lethal ? 0 : 1 }], duration * .8, duration * .2);
      }
    } else if (event.kind === "sweep") {
      const x = event.actor.x * 100 + 50;
      const y = event.actor.y * 100 + 50;
      paths.innerHTML = `<g transform="translate(${x} ${y})">
        <circle r="74" fill="none" stroke="#fff4c3" stroke-width="6" pathLength="1" stroke-dasharray="1"/>
        <circle r="81" fill="none" stroke="#ae5726" stroke-width="3" pathLength="1" stroke-dasharray="1"/>
        </g>` + event.hits.map(({ target }) =>
          `<g transform="translate(${target.x * 100 + 50} ${target.y * 100 + 50})">
            <path d="M-41 31Q-12 2 38 -32L6 0 29 -8Q-4 16 -41 31Z" fill="#fff2ac" stroke="#9b341b" stroke-width="3"/>
          </g>`).join("");
      if (!reduced) {
        for (const ring of paths.querySelectorAll("circle")) {
          animate(ring, [{ strokeDashoffset: "1" }, { strokeDashoffset: "0", offset: .6 }, { opacity: 0 }]);
        }
        for (const cut of paths.querySelectorAll("path")) {
          animate(cut, [{ opacity: 0 }, { opacity: 0, offset: .4 }, { opacity: 1, offset: .6 }, { opacity: 0 }]);
        }
      }
      for (const hit of event.hits) {
        animate(token(hit.target), [{ filter: "brightness(1)" }, { filter: "brightness(2)" },
          { filter: "brightness(1)", opacity: hit.lethal ? 0 : 1 }], duration * .7, duration * .3);
      }
    } else if (event.kind === "loot" || event.kind === "steal") {
      const from = event.kind === "loot" ? event.body : event.king;
      const { x, y } = event.actor;
      const coinX = (from.x - x) * 100;
      const coinY = (from.y - y) * 100;
      paths.innerHTML = `<g transform="translate(${x * 100 + 50} ${y * 100 + 50})">
        <use href="/icons.svg#coin" x="-20" y="-20" width="40" height="40" color="#ffe094"/>
      </g>`;
      if (!reduced) animate(paths.querySelector("use")!, [
        { transform: `translate(${coinX}px, ${coinY}px)` },
        { transform: "translateY(-36px)", offset: .65, opacity: 1 },
        { transform: "translateY(-62px)", opacity: 0 },
      ]);
    } else if (event.kind === "devour") {
      // Close a pair of jaws over the bones, then draw the glow into the ghoul.
      const x = event.target.x * 100 + 50;
      const y = event.target.y * 100 + 50;
      const dx = (event.actor.x - event.target.x) * 100;
      const dy = (event.actor.y - event.target.y) * 100;
      paths.innerHTML = `<g transform="translate(${x} ${y})">
        <g fill="#e4ff9a" stroke="#273512" stroke-width="3" stroke-linejoin="round">
          <path d="M-30 -18Q0 -42 30 -18L20 6 13 -10 6 -1 0 -9 -7 -1 -13 -10 -20 6Z"/>
          <path d="M-28 14L-15 2 -9 13 0 1 9 13 15 2 28 14Q0 41 -28 14Z"/>
        </g></g>`;
      if (!reduced) {
        const jaws = paths.querySelector("g g")!;
        for (const [i, jaw] of [...jaws.children].entries()) {
          animate(jaw, [{ transform: `translateY(${i ? 15 : -15}px)` }, { transform: "none" }], duration * .6);
        }
        animate(jaws, [{ transform: "none" }, { transform: `translate(${dx}px,${dy}px) scale(.2)`, opacity: 0 }],
          duration * .4, duration * .6);
      }
      animate(actor, [{ filter: "brightness(1)" }, { filter: "brightness(1.6) drop-shadow(0 0 9px #c1ef75)" },
        { filter: "brightness(1)" }], duration * .4, duration * .6);
    } else if (event.kind === "transform") {
      const x = event.actor.x * 100 + 50;
      const y = event.actor.y * 100 + 50;
      paths.innerHTML = `<g transform="translate(${x} ${y})">
        <circle r="38" fill="none" stroke="#ffe299" stroke-width="5"/>
        <g><circle r="35" fill="#502116" stroke="#ffae55" stroke-width="3"/>
          <use href="/icons.svg#${event.role}" x="-27" y="-27" width="54" height="54" color="#fff2bf"/>
        </g></g>`;
      if (!reduced) {
        animate(paths.querySelector("circle")!, [
          { opacity: 0, transform: "scale(.5)" }, { opacity: 1, offset: .55 },
          { opacity: 0, transform: "scale(1.65)" },
        ]);
        animate(paths.querySelector("g g")!, [
          { opacity: 0, transform: "scale(.4)" }, { opacity: 1, transform: "scale(1.2)", offset: .6 },
          { opacity: 1, transform: "scale(1)" },
        ]);
      }
    } else if (event.kind === "raise" || event.kind === "convert" || event.kind === "revive") {
      // The new token doesn't exist until this action finishes.
      const converting = event.kind === "convert";
      const glow = event.kind === "revive" ? "#fff2a6" : converting ? "#d1fb73" : "#aeffdf";
      const glyph = event.kind === "revive" ? event.target.role : converting ? "zombie" : "raise";
      if (converting) animate(token(event.target), [{ opacity: 1 }, { opacity: 0 }], duration * .5);
      const x = event.target.x * 100 + 50;
      const y = event.target.y * 100 + 50;
      const arc = `M${event.actor.x * 100 + 50} ${event.actor.y * 100 + 50} Q${x} ${y - 75} ${x} ${y}`;
      paths.innerHTML = `<path d="${arc}" fill="none" stroke="#18504a" stroke-width="9"/>
        <path d="${arc}" fill="none" stroke="${glow}" stroke-width="5" pathLength="1" stroke-dasharray="1"/>
        <g transform="translate(${x} ${y})">
          <circle r="40" fill="#0a3834" stroke="${glow}" stroke-width="4"/>
          <use href="/icons.svg#${glyph}" x="-32" y="-32" width="64" height="64" color="${glow}"/>
        </g>`;
      if (!reduced) {
        animate(paths.querySelector("path:nth-child(2)")!, [{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }], duration * .6);
        animate(paths.querySelector("g")!, [{ opacity: 0 }, { opacity: 0, offset: .35 }, { opacity: 1, offset: .6 }, { opacity: 1 }]);
        animate(paths.querySelector("use")!, [{ transform: "translateY(25px)" }, { transform: "translateY(0)" }], duration * .55, duration * .35);
      }
    } else if (event.kind === "sleep" || event.kind === "equip" || (event.kind === "heal" && event.actor.role === "shaman")) {
      const color = { sleep: "#e4d2ff", equip: "#ffe28c", heal: "#ff8880" }[event.kind];
      const start = event.actor;
      const end = event.target;
      const x = end.x * 100 + 50;
      const y = end.y * 100 + 50;
      const arc = `M${start.x * 100 + 50} ${start.y * 100 + 50} Q${(start.x + end.x) * 50 + 85} ${(start.y + end.y) * 50 + 15} ${x} ${y}`;
      const emblem = {
        sleep: "M5 -29A29 29 0 1 0 28 10A24 24 0 0 1 5 -29ZM16 -24L20 -14 30 -10 20 -6 16 4 12 -6 2 -10 12 -14Z",
        equip: "M0 -29Q15 -21 25 -21L22 5Q20 18 0 29Q-20 18 -22 5L-25 -21ZM-5 -15H5V-7H14V2H5V15H-5V2H-14V-7H-5Z",
        heal: "M0 26C-8 19 -31 4 -27 -13Q-19 -33 0 -16Q19 -33 27 -13C31 4 8 19 0 26Z",
      }[event.kind];
      paths.innerHTML = `<path d="${arc}" fill="none" stroke="#34283b" stroke-width="9"/>
        <path d="${arc}" fill="none" stroke="${color}" stroke-width="5" pathLength="1" stroke-dasharray="1"/>
        <g transform="translate(${x} ${y})"><path d="${emblem}" fill="${color}" fill-rule="evenodd"
          stroke="#34283b" stroke-width="3" stroke-linejoin="round"/></g>`;
      if (!reduced) {
        animate(paths.querySelector("path:nth-child(2)")!, [{ strokeDashoffset: "1" }, { strokeDashoffset: "0" }], duration * .6);
        animate(paths.querySelector("g path")!, [
          { opacity: 0, transform: "scale(.3)" }, { opacity: 1, transform: "scale(1.2)", offset: .6 },
          { opacity: 0, transform: "scale(1)" },
        ], duration * .7, duration * .3);
      }
      animate(token(end), [{ filter: "brightness(1)" }, { filter: "brightness(1.6) drop-shadow(0 0 9px " + color + ")" },
        { filter: "brightness(1)" }], duration * .6, duration * .4);
    } else if ("target" in event) {
      const target = token(event.target);
      const color = { hit: "#ff6339", heal: "#56ffbc", cast: "#bda0ff" }[event.kind];
      const dx = (event.target.x - event.actor.x) * 100;
      const dy = (event.target.y - event.actor.y) * 100;
      const x = event.actor.x * 100 + 50;
      const y = event.actor.y * 100 + 50;
      const length = Math.hypot(dx, dy);
      const angle = Math.atan2(dy, dx) * 180 / Math.PI;
      const pike = event.kind === "hit" && event.actor.role === "pikemen";
      const javelin = event.kind === "hit" && event.actor.role === "amazon";
      const tip = javelin ? "M-38 -3H2V-8L22 0 2 8V3H-38Z"
        : pike ? "M-16 0L1 -9 24 0 1 9Z" : "M-16 -6L8 0L-16 6Z";
      const icon = event.kind === "heal" ? "M-5 -20H5V-5H20V5H5V20H-5V5H-20V-5H-5Z"
        : event.kind === "cast" ? "M0 -26L7 -7L26 0L7 7L0 26L-7 7L-26 0L-7 -7Z" : "M-24 12L18 -21L5 -4L24 -12L-18 21L-5 4Z";
      paths.innerHTML = `<g transform="translate(${x} ${y}) rotate(${angle})">
        <path d="M26 0H${length-22}" stroke="#312719" stroke-width="10" stroke-linecap="round"/>
        <path d="M26 0H${length-22}" stroke="${pike ? "#edc277" : color}" stroke-width="6" stroke-linecap="round"/>
        <path d="${tip}" transform="translate(${length-20} 0)" fill="#fff9de" stroke="#312719" stroke-width="${pike ? 2 : 0}"/></g>
        <g transform="translate(${x + dx} ${y + dy})">
          <path d="${icon}" fill="${color}" stroke="#34283b" stroke-width="2.5"/>
        </g>`;
      const spark = paths.querySelector("g path:last-child")!;
      if (!reduced && pike) {
        const thrust = [{ strokeDashoffset: "1" }, { strokeDashoffset: "0", offset: .6 }, { strokeDashoffset: "1" }];
        for (const shaft of paths.querySelectorAll("g:first-child path:not(:last-child)")) {
          shaft.setAttribute("pathLength", "1");
          shaft.setAttribute("stroke-dasharray", "1");
          animate(shaft, thrust);
        }
        animate(spark, [{ transform: "translateX(26px)" }, { transform: `translateX(${length-20}px)`, offset: .6 },
          { transform: "translateX(26px)" }]);
      } else if (!reduced) {
        animate(spark, [{ transform: "translateX(30px)" }, { transform: "translateX(" + (length-20) + "px)" }], duration * .6);
      }
      if (!reduced && event.kind === "hit" && event.pushedTo) {
        const { x, y } = event.pushedTo;
        animate(target, [{ transform: "none" },
          { transform: translate(x - event.target.x, y - event.target.y) }], duration * .4, duration * .6);
      }
      if (!reduced && event.lethal && shatters(event.target)) {
        // Scatter fragments from the impact point within the existing hit beat.
        const burst = paths.lastElementChild!;
        for (let i = 0; i < 7; i++) {
          const shard = document.createElementNS("http://www.w3.org/2000/svg", "path");
          shard.setAttribute("d", "M-4 -8L5 -5 2 8-4 3Z");
          shard.setAttribute("fill", "#fff0cb");
          shard.setAttribute("stroke", "#493a27");
          burst.append(shard);
          const angle = i * 360 / 7;
          animate(shard, [
            { opacity: 0, transform: `rotate(${angle}deg) translateY(-8px)` },
            { opacity: 1, offset: .18 },
            { opacity: 0, transform: `rotate(${angle}deg) translateY(-${50 + i % 3 * 7}px) rotate(140deg)` },
          ], duration * .4, duration * .6);
        }
      }
      animate(target, [
        { filter: "brightness(1)" },
        { filter: "brightness(1.75) drop-shadow(0 0 8px " + color + ")" },
        { filter: "brightness(1)", opacity: event.lethal ? 0 : 1 },
      ], duration * .7, duration * .3);
    }
  }
  // A browser can delay animation.finished until its next paint. Keep the
  // action clock independent of that frame rate and cancel on Skip.
  await new Promise<void>(resolve => {
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    const timer = setTimeout(finish, duration);
    signal.addEventListener("abort", finish);
  });
  for (const animation of animations) animation.cancel();
  paths.replaceChildren();
  document.querySelector(".acting")?.classList.remove("acting");
}
