// Sonidos de los menús: un clic al moverse, otro al cambiar un valor, al elegir y al volver.
// Están sintetizados (no hay ficheros) y van en un contexto de audio aparte: en la pausa el del
// juego está suspendido para que la música se quede quieta, y el menú de pausa también suena.

export type UiSoundKind = 'move' | 'change' | 'pick' | 'back' | 'deny' | 'start';

/** Notas de cada sonido: [retraso (s), frecuencia inicial y final (Hz), duración (s), forma, volumen]. */
type Note = [number, number, number, number, OscillatorType, number];

const SOUNDS: Record<UiSoundKind, Note[]> = {
  move: [[0, 1500, 1300, 0.03, 'sine', 0.16]],
  change: [[0, 1050, 1050, 0.035, 'triangle', 0.2]],
  pick: [
    [0, 880, 880, 0.045, 'triangle', 0.22],
    [0.045, 1320, 1320, 0.08, 'triangle', 0.22],
  ],
  back: [
    [0, 740, 740, 0.045, 'triangle', 0.2],
    [0.045, 494, 494, 0.07, 'triangle', 0.2],
  ],
  deny: [[0, 170, 150, 0.12, 'square', 0.07]],
  // Arrancar: un arpegio que sube, como encender la radio.
  start: [
    [0, 660, 660, 0.05, 'triangle', 0.2],
    [0.06, 880, 880, 0.05, 'triangle', 0.2],
    [0.12, 1320, 1320, 0.12, 'triangle', 0.22],
  ],
};

export class UiSound {
  private ctx: AudioContext | null = null;
  private out: GainNode | null = null;
  private volume = 0.9;

  setVolume(v: number): void {
    this.volume = v;
    if (this.out) this.out.gain.value = v;
  }

  play(kind: UiSoundKind): void {
    if (this.volume <= 0) return;
    const ctx = this.context();
    if (!ctx) return;
    if (ctx.state !== 'running') void ctx.resume();
    const t0 = ctx.currentTime + 0.005;
    for (const [delay, f0, f1, dur, type, vol] of SOUNDS[kind]) {
      const t = t0 + delay;
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + 0.004);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g).connect(this.out!);
      o.start(t);
      o.stop(t + dur + 0.02);
    }
  }

  /** El contexto se crea con el primer sonido, que siempre llega con una tecla o un clic. */
  private context(): AudioContext | null {
    if (this.ctx) return this.ctx;
    try {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
    } catch {
      return null;
    }
    this.out = this.ctx.createGain();
    this.out.gain.value = this.volume;
    this.out.connect(this.ctx.destination);
    return this.ctx;
  }
}
