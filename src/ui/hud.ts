import { t } from '../i18n';

// HUD en HTML/SVG encima del canvas. El centro de la pantalla queda para la carretera y las
// líneas; lo que se mira de reojo va en las esquinas:
// - arriba a la izquierda, los puntos y la racha (×2, ×3, ×4 y cuánto falta para el siguiente);
// - arriba en el centro, por dónde va la canción;
// - abajo a la derecha, el salpicadero: revoluciones, marcha y velocidad, y debajo el motor y el
//   nitro (con el dedo, el salpicadero sube a la esquina y el motor a la barra de la canción, para
//   dejar abajo sitio a los pulgares);
// - abajo a la izquierda, la radio.
// Lo que pide reacción (el acierto, el aviso de motor roto) va cerca del coche o en los bordes.

const CX = 120;
const CY = 112;
const R = 92;
/** El arco de las revoluciones va de 210° a -30° (240° en total). */
const SWEEP = 240;

function polar(v: number, r: number): [number, number] {
  const a = ((210 - SWEEP * v) * Math.PI) / 180;
  return [CX + r * Math.cos(a), CY - r * Math.sin(a)];
}

function arc(v0: number, v1: number, r: number): string {
  const [x0, y0] = polar(v0, r);
  const [x1, y1] = polar(v1, r);
  const large = (v1 - v0) * SWEEP > 180 ? 1 : 0;
  return `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`;
}

/** Rayitas del cuentarrevoluciones, una cada 10 %. */
function ticks(): string {
  let d = '';
  for (let i = 0; i <= 10; i++) {
    const [x0, y0] = polar(i / 10, R + 9);
    const [x1, y1] = polar(i / 10, R + (i % 5 === 0 ? 17 : 14));
    d += `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} `;
  }
  return d;
}

export interface HudState {
  score: number;
  engine: number;
  gear: number;
  kmh: number;
  /** De 0 a 1. */
  rpm: number;
  /** Sentido de la próxima línea, 0 si no hay. */
  nextDir: 0 | 1 | -1;
  /** Marcha que deja la próxima línea. */
  nextGear: number;
  /** De 0 (lejos) a 1 (encima). */
  nextNear: number;
  multiplier: number;
  /** Cambios buenos seguidos. */
  streak: number;
  /** Lo que queda de nitro, de 0 a 1 (0 = sin nitro). */
  nitro: number;
  /** Parte de la canción ya sonada (null en el infinito, que no acaba). */
  progress: number | null;
  /** Tiempo para enseñar junto a la barra de la canción. */
  clock: string;
}

export type JudgeKind = 'perfect' | 'good' | 'bad';

/** Cada cuántos cambios buenos sube el multiplicador (config.STREAK.every). */
const PIPS = 5;

export class Hud {
  private readonly root: HTMLDivElement;
  private readonly q: <T extends Element = HTMLElement>(sel: string) => T;
  private readonly scoreEl: HTMLElement;
  private readonly comboEl: HTMLElement;
  private readonly multEl: HTMLElement;
  private readonly pips: HTMLElement[];
  private readonly progEl: HTMLElement;
  private readonly progFill: HTMLElement;
  private readonly clockEl: HTMLElement;
  private readonly trackEl: HTMLElement;
  private readonly dashEl: HTMLElement;
  private readonly rpmFill: SVGPathElement;
  private readonly gearEl: SVGTextElement;
  private readonly speedEl: SVGTextElement;
  private readonly nextEl: SVGTextElement;
  private readonly engineEl: HTMLElement;
  private readonly engineFill: HTMLElement;
  private readonly engineGhost: HTMLElement;
  private readonly engineNum: HTMLElement;
  private readonly nitroEl: HTMLElement;
  private readonly nitroFill: HTMLElement;
  private readonly judgeEl: HTMLElement;
  private readonly radioEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly cardEl: HTMLElement;
  private readonly warnEl: HTMLElement;
  private readonly boostEl: HTMLElement;
  private readonly hitEl: HTMLElement;
  private readonly tuneEl: HTMLElement;
  /** Segundos de carrera que le quedan a cada mensaje (en pausa no corren). */
  private radioLeft = 0;
  private hintLeft = 0;
  private cardLeft = 0;
  private last: Partial<HudState> = {};

  constructor(container: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'hud';
    this.root.innerHTML = `
      <div class="hud-edge hud-warn"></div>
      <div class="hud-edge hud-boost"></div>
      <div class="hud-edge hud-hit"></div>
      <div class="hud-tl">
        <div class="hud-score"><span class="hud-k" data-t="score"></span><b>0</b></div>
        <div class="hud-combo"><span class="hud-mult">×1</span><span class="hud-pips">${'<i></i>'.repeat(PIPS)}</span></div>
      </div>
      <div class="hud-prog">
        <div class="hud-prog-k"><span class="hud-track"></span><span class="hud-clock"></span></div>
        <div class="hud-prog-t"><i></i></div>
      </div>
      <div class="hud-card"><div class="hud-card-k"></div><div class="hud-card-t"></div><div class="hud-card-s"></div></div>
      <div class="hud-hint"></div>
      <div class="hud-judge"><b></b><span></span></div>
      <div class="hud-radio"><div class="hud-radio-k"><span class="hud-onair"><i></i><i></i><i></i></span><b>Vela</b><span>Night Shift FM</span></div><div class="hud-radio-t"></div></div>
      <div class="hud-dash">
        <svg viewBox="0 0 240 196" aria-hidden="true">
          <path class="tach-ticks" d="${ticks()}"/>
          <path class="tach-zone low" d="${arc(0, 0.14, R + 9)}"/>
          <path class="tach-zone red" d="${arc(0.86, 1, R + 9)}"/>
          <path class="tach-track" d="${arc(0, 1, R)}"/>
          <path class="tach-fill" d="${arc(0, 1, R)}" pathLength="100" stroke-dasharray="0 100"/>
          <text class="tach-next" x="${CX}" y="${CY - 34}"></text>
          <text class="tach-gear" x="${CX}" y="${CY + 30}">1</text>
          <text class="tach-speed" x="${CX}" y="${CY + 58}"></text>
        </svg>
      </div>
      <div class="hud-meters">
        <div class="hud-meter hud-engine">
          <div class="hud-meter-k"><span data-t="engine"></span><b class="hud-engine-n">100</b></div>
          <div class="hud-meter-t"><i class="ghost"></i><i class="fill"></i></div>
        </div>
        <div class="hud-meter hud-nitro">
          <div class="hud-meter-k"><span>NITRO</span></div>
          <div class="hud-meter-t"><i class="fill"></i></div>
        </div>
      </div>
      <div class="hud-tune"></div>`;
    container.appendChild(this.root);

    this.q = <T extends Element = HTMLElement>(sel: string): T => this.root.querySelector(sel) as T;
    const q = this.q;
    this.scoreEl = q('.hud-score b');
    this.comboEl = q('.hud-combo');
    this.multEl = q('.hud-mult');
    this.pips = [...this.root.querySelectorAll<HTMLElement>('.hud-pips i')];
    this.progEl = q('.hud-prog');
    this.progFill = q('.hud-prog-t i');
    this.clockEl = q('.hud-clock');
    this.trackEl = q('.hud-track');
    this.dashEl = q('.hud-dash');
    this.rpmFill = q<SVGPathElement>('.tach-fill');
    this.gearEl = q<SVGTextElement>('.tach-gear');
    this.speedEl = q<SVGTextElement>('.tach-speed');
    this.nextEl = q<SVGTextElement>('.tach-next');
    this.engineEl = q('.hud-engine');
    this.engineFill = q('.hud-engine .fill');
    this.engineGhost = q('.hud-engine .ghost');
    this.engineNum = q('.hud-engine-n');
    this.nitroEl = q('.hud-nitro');
    this.nitroFill = q('.hud-nitro .fill');
    this.judgeEl = q('.hud-judge');
    this.radioEl = q('.hud-radio');
    this.hintEl = q('.hud-hint');
    this.cardEl = q('.hud-card');
    this.warnEl = q('.hud-warn');
    this.boostEl = q('.hud-boost');
    this.hitEl = q('.hud-hit');
    this.tuneEl = q('.hud-tune');
    this.relabel();
  }

  /** Cambio de emisora en el modo infinito: fundido rápido a negro y vuelta. */
  tune(): void {
    restart(this.tuneEl, 'go');
  }

  /** Muestra u oculta el HUD de carrera (en los menús no se ve). */
  setVisible(on: boolean): void {
    this.root.classList.toggle('off', !on);
  }

  /** Color de acento del nivel. */
  setAccent(hex: number): void {
    this.root.style.setProperty('--accent', `#${hex.toString(16).padStart(6, '0')}`);
  }

  /** Lo que sale encima de la barra de la canción: el nivel o la vuelta del infinito. */
  setTrack(text: string): void {
    this.trackEl.textContent = text;
  }

  /** Cartel del principio: qué nivel es y qué suena. Se va solo a los `seconds` de carrera. */
  intro(kicker: string, title: string, sub: string, seconds = 3.2): void {
    this.cardEl.querySelector('.hud-card-k')!.textContent = kicker;
    this.cardEl.querySelector('.hud-card-t')!.textContent = title;
    this.cardEl.querySelector('.hud-card-s')!.textContent = sub;
    this.cardEl.classList.add('on');
    this.cardLeft = seconds;
  }

  /** Vela habla por la radio durante `seconds` de carrera. */
  radio(text: string, seconds = 7): void {
    this.radioEl.querySelector('.hud-radio-t')!.textContent = text;
    this.radioEl.classList.add('on');
    this.radioLeft = seconds;
  }

  /** Texto de ayuda del tutorial, durante `seconds` de carrera. */
  hint(text: string, seconds = 4): void {
    this.hintEl.textContent = text;
    this.hintEl.classList.add('on');
    this.hintLeft = seconds;
  }

  /**
   * Gasta el tiempo de los mensajes. Solo se llama en carrera: si el jugador pausa justo cuando
   * sale un texto del tutorial, al volver lo sigue teniendo delante.
   */
  tick(dt: number): void {
    if (this.radioLeft > 0 && (this.radioLeft -= dt) <= 0) this.radioEl.classList.remove('on');
    if (this.hintLeft > 0 && (this.hintLeft -= dt) <= 0) this.hintEl.classList.remove('on');
    if (this.cardLeft > 0 && (this.cardLeft -= dt) <= 0) this.cardEl.classList.remove('on');
  }

  clearMessages(): void {
    for (const el of [this.radioEl, this.hintEl, this.cardEl]) el.classList.remove('on');
    this.radioLeft = 0;
    this.hintLeft = 0;
    this.cardLeft = 0;
  }

  /** Vuelve a escribir los textos fijos tras cambiar de idioma. */
  relabel(): void {
    for (const el of this.root.querySelectorAll<HTMLElement>('[data-t]')) el.textContent = t(el.dataset.t as 'score' | 'engine');
  }

  update(s: HudState): void {
    const l = this.last;
    if (l.score !== s.score) this.scoreEl.textContent = s.score.toLocaleString();
    this.combo(s, l);
    if (l.progress !== s.progress) {
      this.progEl.classList.toggle('open', s.progress === null);
      if (s.progress !== null) this.progFill.style.transform = `scaleX(${s.progress.toFixed(4)})`;
    }
    if (l.clock !== s.clock) this.clockEl.textContent = s.clock;

    // Salpicadero: el arco de revoluciones se tiñe con el color de la próxima línea (azul subir,
    // rojo bajar) y se enciende según se acerca; encima, la flecha y la marcha que toca.
    this.rpmFill.setAttribute('stroke-dasharray', `${(s.rpm * 100).toFixed(1)} 100`);
    if (l.nextDir !== s.nextDir || l.nextGear !== s.nextGear) {
      this.dashEl.classList.toggle('up', s.nextDir === 1);
      this.dashEl.classList.toggle('down', s.nextDir === -1);
      this.nextEl.textContent = s.nextDir === 0 ? '' : `${s.nextDir === 1 ? '▲' : '▼'} ${s.nextGear}`;
    }
    if (l.nextNear !== s.nextNear) this.dashEl.style.setProperty('--near', s.nextNear.toFixed(2));
    if (l.gear !== s.gear) {
      this.gearEl.textContent = String(s.gear);
      if (l.gear !== undefined) restart(this.gearEl, 'pop');
    }
    if (l.kmh !== s.kmh) this.speedEl.textContent = `${s.kmh} km/h`;

    if (l.engine !== s.engine) {
      const e = Math.max(0, Math.min(100, s.engine));
      this.engineFill.style.width = `${e}%`;
      this.engineGhost.style.width = `${e}%`;
      this.engineNum.textContent = String(Math.round(e));
      this.engineEl.classList.toggle('mid', e <= 60 && e > 30);
      this.engineEl.classList.toggle('low', e <= 30);
      this.warnEl.classList.toggle('on', e <= 30);
      if (l.engine !== undefined && e < l.engine) restart(this.engineEl, 'hurt');
    }
    const nitroOn = s.nitro > 0;
    if ((l.nitro ?? 0) > 0 !== nitroOn) {
      this.nitroEl.classList.toggle('on', nitroOn);
      this.boostEl.classList.toggle('on', nitroOn);
    }
    if (nitroOn) this.nitroFill.style.transform = `scaleX(${s.nitro.toFixed(3)})`;
    this.last = { ...s };
  }

  /** Multiplicador y las cinco luces de la racha: cuántos cambios buenos faltan para el siguiente. */
  private combo(s: HudState, l: Partial<HudState>): void {
    if (l.multiplier === s.multiplier && l.streak === s.streak) return;
    const max = s.multiplier >= 4;
    const lit = max ? PIPS : s.streak % PIPS;
    this.pips.forEach((p, i) => p.classList.toggle('on', i < lit));
    this.comboEl.classList.toggle('hot', s.multiplier > 1);
    this.comboEl.classList.toggle('max', max);
    if (l.multiplier !== s.multiplier) this.multEl.textContent = `×${s.multiplier}`;
    if (l.multiplier !== undefined && s.multiplier > l.multiplier) restart(this.comboEl, 'up');
    // Racha rota: las luces se apagan de golpe con un parpadeo rojo.
    if (l.streak !== undefined && s.streak < l.streak && l.streak > 0) restart(this.comboEl, 'broke');
  }

  /** Texto de acierto o fallo junto al coche; `sub` dice si fue pronto o tarde. */
  judge(text: string, kind: JudgeKind, sub = ''): void {
    this.judgeEl.querySelector('b')!.textContent = text;
    this.judgeEl.querySelector('span')!.textContent = sub;
    this.judgeEl.className = `hud-judge ${kind}`;
    restart(this.judgeEl, 'pop');
  }

  /** Golpe: un fogonazo rojo en los bordes. */
  hit(): void {
    restart(this.hitEl, 'go');
  }
}

/** Vuelve a lanzar una animación de CSS quitando y poniendo su clase. */
function restart(el: Element, cls: string): void {
  el.classList.remove(cls);
  void (el as HTMLElement).getBoundingClientRect();
  el.classList.add(cls);
}
