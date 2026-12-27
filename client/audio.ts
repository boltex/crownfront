import { shatters, type Event } from "../shared/board.js";

export function cueFor(event: Event) {
  if (event.kind === "launch") return "bow";
  if (event.kind === "reload") return "armor";
  if (event.kind === "impact") return "shift";
  if (event.kind === "kingFall") return "shatter";
  if (event.kind === "blast") return "lightning";
  if (event.kind === "loot" || event.kind === "steal") return "equip";
  if (event.kind === "revive") return "heal";
  if (event.kind === "heal" && event.actor.role === "shaman") return "lifegift";
  if ((event.kind === "move" || event.kind === "hold") && event.actor.role === "flagbearer") return "banner";
  if (event.kind === "move" && (event.actor.role === "knight" || event.actor.role === "guard")) return "armor";
  if (event.kind === "move" && (event.actor.role === "wolf" || event.actor.role === "beast")) return "paws";
  if (event.kind === "move" && event.actor.role === "fairy") return "flutter";
  if (event.kind === "move" && event.actor.role === "ghost") return "drift";
  if (event.kind === "hit" && event.lethal && shatters(event.target)) return "shatter";
  if (event.kind === "hit") {
    if (event.actor.role === "archer" || event.actor.role === "elf" || event.actor.role === "amazon") return "bow";
    if (event.actor.role === "pikemen") return "thrust";
    if (["zombie", "wolf", "beast", "ghoul"].includes(event.actor.role)) return "bite";
    return "blade";
  }
  return event.kind;
}

type Cue = ReturnType<typeof cueFor>;
export const SAMPLE_RATE = 24000;

// Synthesize short, mono effects locally. The impact follows the animated spark
// even in slow replay, while the instruments keep their normal pitch and decay.
export function synthesize(cue: Cue, durationMs: number) {
  const samples = new Float32Array(Math.round(SAMPLE_RATE * durationMs / 1000));
  // Compress the envelope of short actions so their last note still fades
  // before the next piece acts. Keep pitch independent of animation speed.
  const scale = Math.min(1, durationMs / 400);
  const impact = Math.max(400, durationMs) * .0006;
  let seed = 41;
  function layer(start: number, length: number, volume: number, from: number, to = from) {
    let phase = 0;
    let noise = 0;
    const offset = Math.round(start * scale * SAMPLE_RATE);
    const count = Math.round(length * scale * SAMPLE_RATE);
    for (let i = 0; i < count; i++) {
      const t = i / count;
      const envelope = Math.min(1, i / 72) * (1 - t) ** 3;
      if (from === 0) {
        seed = seed * 16807 % 2147483647;
        noise = noise * .65 + .35 * (2 * seed / 2147483647 - 1);
      } else {
        phase += 2 * Math.PI * (from + (to - from) * t) / SAMPLE_RATE;
      }
      samples[offset + i]! += volume * envelope * (from === 0 ? noise : Math.sin(phase));
    }
  }
  function tap(start: number, pitch: number, level: number) {
    layer(start, .105, level, pitch, pitch * .38);
    layer(start, .054, level * .7, 0);
    layer(start, .052, level * .3, pitch * 3);
  }
  switch (cue) {
    case "capture":
      layer(0, impact, .14, 620, 80);
      layer(impact, .3, .31, 0);
      tap(impact, 160, .38);
      tap(impact + .055, 480, .16);
      break;
    case "hold":
      layer(0, .18, .095, 392);
      layer(0, .095, .038, 784);
      break;
    case "move":
      layer(0, .17, .095, 0);
      tap(.115, 260, .18);
      break;
    case "paws":
      tap(.015, 210, .13);
      tap(.075, 180, .105);
      tap(.18, 190, .12);
      break;
    case "flutter":
      for (const start of [0, .065, .13]) {
        layer(start, .09, .11, 0);
        layer(start, .075, .055, 650, 990);
      }
      break;
    case "charge":
      layer(0, .28, .1, 392, 784);
      layer(.11, .22, .08, 784, 1175);
      break;
    case "cooldown":
      layer(0, .32, .085, 523, 262);
      layer(.08, .25, .06, 392, 196);
      break;
    case "polymorph":
      layer(0, impact + .08, .12, 330, 988);
      layer(0, impact + .08, .12, 988, 330);
      layer(impact, .15, .13, 1319);
      layer(impact, .15, .1, 880);
      break;
    case "drift":
      layer(0, .32, .08, 294, 392);
      layer(.03, .3, .07, 298, 401);
      layer(.08, .22, .08, 0);
      break;
    case "touch":
      layer(0, .28, .095, 294, 440);
      layer(impact, .15, .12, 660, 587);
      break;
    case "eject":
      layer(0, .29, .11, 660, 220);
      layer(.025, .3, .095, 648, 226);
      layer(impact, .15, .13, 165, 494);
      break;
    case "possess":
      layer(0, impact + .1, .11, 220, 660);
      layer(.025, impact + .1, .095, 226, 648);
      layer(impact, .15, .13, 494, 165);
      layer(impact, .14, .09, 0);
      break;
    case "sleep":
      layer(0, impact + .1, .095, 1319);
      layer(impact / 2, .2, .105, 988);
      layer(impact, .15, .14, 659);
      layer(impact, .12, .055, 1323);
      break;
    case "wake":
      layer(0, .24, .12, 196, 147);
      layer(.04, .17, .07, 0);
      layer(.2, .16, .095, 392, 523);
      break;
    case "bite":
      layer(0, .2, .11, 138, 52);
      layer(.03, .17, .095, 151, 63);
      layer(impact, .12, .34, 0);
      tap(impact, 240, .25);
      break;
    case "devour":
      layer(0, impact + .12, .18, 168, 43);
      layer(.02, impact + .1, .12, 185, 55);
      tap(impact * .55, 510, .18);
      layer(impact, .11, .35, 0);
      tap(impact, 320, .23);
      tap(impact + .04, 150, .2);
      break;
    case "convert":
      layer(0, impact + .1, .16, 250, 60);
      layer(.025, impact + .09, .13, 262, 53);
      tap(impact, 131, .24);
      layer(impact, .14, .1, 310, 930);
      break;
    case "transform":
      tap(0, 135, .23);
      layer(0, impact + .11, .14, 98, 196);
      layer(.04, impact + .09, .09, 147, 294);
      tap(impact, 220, .26);
      layer(impact, .15, .1, 880, 872);
      break;
    case "lightning":
      layer(0, impact, .085, 480, 2100);
      layer(impact * .55, .085, .24, 0);
      layer(impact, .14, .5, 0);
      layer(impact, .12, .16, 185, 48);
      layer(impact + .03, .065, .095, 2100, 250);
      layer(impact + .07, .075, .21, 0);
      break;
    case "sweep":
      layer(0, impact, .29, 0);
      layer(.03, .18, .08, 900, 180);
      tap(impact, 350, .19);
      layer(impact, .14, .14, 1580, 1490);
      layer(impact, .14, .08, 2060, 1960);
      break;
    case "armor":
      layer(0, .15, .12, 0);
      tap(.075, 125, .24);
      layer(.09, .13, .045, 1090, 970);
      layer(.105, .12, .035, 1430, 1390);
      break;
    case "blade":
      layer(0, .21, .23, 0);
      tap(impact, 184, .2);
      layer(impact, .15, .104, 1180, 1120);
      layer(impact, .09, .044, 1820);
      break;
    case "thrust":
      layer(0, .19, .2, 0);
      layer(.02, .19, .07, 330, 920);
      tap(impact, 140, .24);
      layer(impact, .15, .12, 1740, 1560);
      layer(impact, .09, .06, 2210);
      break;
    case "bow":
      layer(0, .15, .15, 680, 240);
      layer(.03, .18, .13, 0);
      tap(impact, 310, .22);
      break;
    case "shatter":
      layer(0, .18, .17, 0);
      layer(impact, .12, .32, 0);
      tap(impact, 1050, .18);
      tap(impact + .021, 635, .14);
      tap(impact + .045, 840, .1);
      break;
    case "heal":
      layer(0, .22, .105, 523);
      layer(.075, .24, .095, 659);
      layer(.15, .23, .085, 784);
      break;
    case "lifegift":
      tap(0, 175, .24);
      tap(.09, 138, .14);
      layer(.02, impact + .09, .12, 220, 660);
      layer(impact, .15, .11, 880);
      break;
    case "equip":
      tap(.025, 310, .18);
      layer(.025, .14, .085, 1280, 1240);
      tap(impact, 450, .19);
      layer(impact, .15, .12, 1975);
      layer(impact, .1, .075, 2637);
      break;
    case "banner":
      layer(0, .16, .17, 0);
      layer(.075, .17, .22, 0);
      layer(.11, .2, .11, 294);
      layer(.19, .18, .08, 440);
      break;
    case "cast":
      layer(0, .34, .125, 262, 1047);
      layer(.05, .33, .09, 392, 1568);
      break;
    case "raise":
      layer(0, impact + .09, .19, 0);
      layer(0, impact + .12, .135, 98, 392);
      layer(.045, impact + .07, .09, 147, 588);
      tap(impact, 715, .15);
      tap(impact + .041, 498, .14);
      break;
    case "withdraw":
      layer(0, .23, .125, 392, 330);
      layer(.14, .25, .13, 294, 196);
      break;
    case "shift":
      layer(0, .49, .21, 0);
      layer(.045, .44, .2, 134, 52);
      break;
  }
  return samples;
}

export class BattleSounds {
  private context?: AudioContext;
  private current?: AudioBufferSourceNode;
  private buffers = new Map<string, AudioBuffer>();
  enabled = true;

  // Called synchronously from a player gesture, before any server round trip.
  unlock() {
    if (!this.enabled) return;
    try {
      this.context ??= new AudioContext();
      if (this.context.state !== "running") void this.context.resume().catch(() => {});
    } catch {
      // A browser without audio output can still run the entire battle.
      this.enabled = false;
    }
  }

  stop() {
    this.current?.stop();
    this.current = undefined;
  }

  play(event: Event, durationMs: number) {
    const context = this.context;
    if (!this.enabled || !context || context.state !== "running") return;
    this.stop();
    const cue = cueFor(event);
    const key = cue + durationMs;
    let buffer = this.buffers.get(key);
    if (!buffer) {
      const samples = synthesize(cue, durationMs);
      buffer = context.createBuffer(1, samples.length, SAMPLE_RATE);
      buffer.copyToChannel(samples, 0);
      this.buffers.set(key, buffer);
    }
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start();
    this.current = source;
  }
}
