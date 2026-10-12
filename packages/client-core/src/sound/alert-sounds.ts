/**
 * In-page alert sounds (PRD 04 ORD-FR-49, -58; brief §12). Synthesised with
 * Web Audio, so there are no files to load and every sound is distinct in
 * pitch and rhythm: a cook can tell "new" from "cancelled" without looking.
 *
 * Browsers block audio until a user gesture. `state` is `blocked` until
 * `unlock()` runs inside a gesture handler; the UI shows "Sound is blocked —
 * tap to enable" meanwhile. Mute is a device preference the caller passes in.
 */

export type AlertSound =
  | 'newOrder'
  | 'urgentOrder'
  | 'itemCancelled'
  | 'allReady'
  | 'approval'
  | 'hallReady'
  | 'serviceCall'
  | 'tick';
export type SoundState = 'unsupported' | 'blocked' | 'ready';

interface Note {
  /** Hz */
  readonly f: number;
  /** Offset from the start, ms. */
  readonly at: number;
  /** ms */
  readonly len: number;
  readonly type?: OscillatorType;
  /** A harmonic above the note at this gain (bell-like). */
  readonly bell?: boolean;
}

export const SOUND_PATTERNS: Readonly<Record<AlertSound, readonly Note[]>> = {
  // Two rising tones.
  newOrder: [
    { f: 660, at: 0, len: 120 },
    { f: 880, at: 150, len: 160 },
  ],
  // Double beep, twice.
  urgentOrder: [
    { f: 880, at: 0, len: 80, type: 'square' },
    { f: 880, at: 130, len: 80, type: 'square' },
    { f: 880, at: 400, len: 80, type: 'square' },
    { f: 880, at: 530, len: 80, type: 'square' },
  ],
  // One low tone.
  itemCancelled: [{ f: 330, at: 0, len: 260, type: 'triangle' }],
  // Three-note chime.
  allReady: [
    { f: 523, at: 0, len: 140 },
    { f: 659, at: 150, len: 140 },
    { f: 784, at: 300, len: 260 },
  ],
  // Bell, with a harmonic.
  approval: [
    { f: 784, at: 0, len: 420, bell: true },
    { f: 988, at: 450, len: 420, bell: true },
  ],
  hallReady: [
    { f: 587, at: 0, len: 180 },
    { f: 784, at: 200, len: 260 },
  ],
  // A guest called from the table (restroiq-gaps-brief §2, D-WC-4): a
  // quick high double ping, short and unlike the approval bell.
  serviceCall: [
    { f: 1046, at: 0, len: 110, bell: true },
    { f: 1046, at: 160, len: 160, bell: true },
  ],
  tick: [{ f: 1200, at: 0, len: 40 }],
};

export interface AlertSounds {
  readonly state: SoundState;
  /** Call from a user gesture; resolves to the new state. */
  unlock(): Promise<SoundState>;
  /** Play unless muted / blocked; `id` de-duplicates (one sound per event). */
  play(sound: AlertSound, id?: string): boolean;
  /** Notify on state changes. */
  onChange(fn: (state: SoundState) => void): () => void;
}

type AudioCtor = new () => AudioContext;

export function createAlertSounds(options: {
  isMuted: () => boolean;
  maxGain?: number;
  context?: AudioCtor;
}): AlertSounds {
  const Ctor: AudioCtor | undefined =
    options.context ??
    (typeof window !== 'undefined'
      ? ((window as unknown as { AudioContext?: AudioCtor; webkitAudioContext?: AudioCtor })
          .AudioContext ??
        (window as unknown as { webkitAudioContext?: AudioCtor }).webkitAudioContext)
      : undefined);
  const maxGain = Math.min(options.maxGain ?? 0.6, 0.6);
  let ctx: AudioContext | null = null;
  let state: SoundState = Ctor ? 'blocked' : 'unsupported';
  const listeners = new Set<(s: SoundState) => void>();
  const played = new Map<string, number>();
  let lastAt = 0;

  const set = (next: SoundState) => {
    if (next === state) return;
    state = next;
    for (const l of listeners) l(state);
  };

  function schedule(note: Note) {
    if (!ctx) return;
    const start = ctx.currentTime + note.at / 1000;
    const end = start + note.len / 1000;
    const voices = note.bell
      ? [
          [note.f, 1],
          [note.f * 2.76, 0.25],
        ]
      : [[note.f, 1]];
    for (const [f, g] of voices) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = note.type ?? 'sine';
      osc.frequency.value = f!;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(maxGain * g!, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(end + 0.02);
    }
  }

  return {
    get state() {
      return state;
    },
    async unlock() {
      if (!Ctor) return state;
      try {
        ctx ??= new Ctor();
        if (ctx.state === 'suspended') await ctx.resume();
        set(ctx.state === 'running' ? 'ready' : 'blocked');
      } catch {
        set('blocked');
      }
      return state;
    },
    play(sound, id) {
      if (state !== 'ready' || !ctx || options.isMuted()) return false;
      const now = Date.now();
      if (now - lastAt < 150) return false;
      if (id) {
        if (played.has(id)) return false;
        played.set(id, now);
        if (played.size > 500) {
          for (const [k, t] of played) if (now - t > 10 * 60_000) played.delete(k);
        }
      }
      lastAt = now;
      for (const note of SOUND_PATTERNS[sound]) schedule(note);
      return true;
    },
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
