import { type SoundName } from "../types/LevelConfig";

let audio: AudioContext | null = null;
let noise: AudioBuffer | null = null;

/** Nothing makes a sound until the page has been clicked on. */
function context(): AudioContext | null {
  if (!navigator.userActivation?.hasBeenActive) return null;
  audio ??= new AudioContext();
  void audio.resume();
  return audio;
}

function hiss(ctx: BaseAudioContext): AudioBuffer {
  if (noise && noise.sampleRate === ctx.sampleRate) return noise;
  noise = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  return noise;
}

/** Filtered noise that swells and dies: most of what there is to hear in a building. */
function breath(ctx: BaseAudioContext, at: number, length: number, type: BiquadFilterType, from: number, to: number, q: number, level: number, attack = 0.1) {
  const source = ctx.createBufferSource();
  source.buffer = hiss(ctx);
  source.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(from, at);
  filter.frequency.exponentialRampToValueAtTime(to, at + length);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + length * attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  source.connect(filter).connect(gain).connect(ctx.destination);
  source.start(at, Math.random() * 2);
  source.stop(at + length + 0.05);
}

function tone(ctx: BaseAudioContext, at: number, length: number, from: number, to: number, level: number, type: OscillatorType = "sine") {
  const o = ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(from, at);
  o.frequency.exponentialRampToValueAtTime(to, at + length);
  const gain = ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + Math.min(0.03, length * 0.2));
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  o.connect(gain).connect(ctx.destination);
  o.start(at);
  o.stop(at + length + 0.05);
}

type Event = "ding" | "train" | "lift" | "scrape" | "caught" | "twitch";

const VOICES: Record<SoundName | Event, (ctx: BaseAudioContext, t: number) => void> = {
  // Somebody swimming a length, a long way off, and the room they are doing it in
  pool: (ctx, t) => {
    for (let i = 0; i < 4; i++) breath(ctx, t + i * 0.9 + Math.random() * 0.2, 1.1, "bandpass", 900, 420, 1.2, 0.018, 0.15);
    breath(ctx, t, 5, "lowpass", 380, 260, 0.5, 0.012, 0.4);
  },
  cough: (ctx, t) => {
    for (const d of Math.random() < 0.5 ? [0, 0.34] : [0, 0.3, 0.72]) {
      breath(ctx, t + d, 0.2, "bandpass", 760, 330, 2.2, 0.09, 0.06);
      breath(ctx, t + d + 0.05, 0.7, "lowpass", 600, 240, 0.6, 0.012, 0.1);
    }
  },
  tumble: (ctx, t) => {
    for (let i = 0; i < 5; i++) breath(ctx, t + i * 0.82, 0.3, "lowpass", 190, 90, 1, 0.06, 0.1);
    breath(ctx, t, 4.2, "lowpass", 160, 150, 0.6, 0.018, 0.3);
  },
  hum: (ctx, t) => {
    tone(ctx, t, 6, 119, 121, 0.008, "triangle");
    breath(ctx, t, 6, "lowpass", 420, 400, 0.4, 0.014, 0.4);
  },
  rails: (ctx, t) => {
    for (const d of [0, 0.16, 1.15, 1.31, 2.3, 2.46]) breath(ctx, t + d, 0.13, "bandpass", 260, 130, 1.4, 0.05, 0.05);
    breath(ctx, t, 3.6, "lowpass", 220, 210, 0.5, 0.022, 0.4);
  },
  wind: (ctx, t) => breath(ctx, t, 7, "bandpass", 240 + Math.random() * 120, 190, 2.4, 0.03, 0.45),
  tannoy: (ctx, t) => {
    // The chime before an announcement. There is no announcement.
    [523, 659, 784].forEach((f, i) => tone(ctx, t + i * 0.38, 1.3, f, f * 0.998, 0.014));
  },
  // Plaster on a floor, and then not
  scrape: (ctx, t) => {
    breath(ctx, t, 0.28, "bandpass", 420, 260, 1.6, 0.05, 0.3);
    breath(ctx, t + 0.2, 0.12, "lowpass", 160, 90, 1, 0.07, 0.05);
  },
  // Something turning further than it was meant to
  twitch: (ctx, t) => breath(ctx, t, 0.05 + Math.random() * 0.04, "bandpass", 1500 + Math.random() * 1400, 700, 5, 0.11, 0.05),
  caught: (ctx, t) => {
    breath(ctx, t, 0.5, "lowpass", 300, 70, 0.8, 0.22, 0.04);
    tone(ctx, t, 1.6, 74, 38, 0.09);
  },
  ding: (ctx, t) => [988, 784].forEach((f, i) => tone(ctx, t + i * 0.28, 1.2, f, f * 0.998, 0.03)),
  train: (ctx, t) => {
    breath(ctx, t, 8, "lowpass", 160, 420, 0.7, 0.13, 0.75);
    breath(ctx, t + 4.5, 3.4, "bandpass", 2600, 1500, 9, 0.02, 0.5);
  },
  lift: (ctx, t) => {
    tone(ctx, t, 5.5, 62, 58, 0.03, "triangle");
    breath(ctx, t, 5.5, "lowpass", 240, 200, 0.6, 0.03, 0.2);
  },
};

const EVERY: Record<SoundName, [number, number]> = {
  pool: [6, 16], cough: [22, 60], tumble: [4.1, 4.1], hum: [5, 5], rails: [3.45, 3.45], wind: [6, 14], tannoy: [35, 80],
};

export function play(name: SoundName | Event) {
  const ctx = context();
  if (ctx) VOICES[name](ctx, ctx.currentTime + 0.03);
}

/** Whatever can be heard in a level, again and again and not quite regularly. */
export class Sounds {
  private next = new Map<SoundName, number>();
  constructor(names: SoundName[]) {
    for (const n of names) this.next.set(n, EVERY[n][0] > 8 ? EVERY[n][0] : 1);
  }
  update(time: number) {
    for (const [name, at] of this.next) {
      if (time < at) continue;
      const [least, most] = EVERY[name];
      this.next.set(name, time + least + Math.random() * (most - least));
      play(name);
    }
  }
}
