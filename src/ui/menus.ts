import type { UiSoundKind } from '../audio/ui';
import type { Difficulty } from '../config';
import { ENDLESS_ACCENT, ENDLESS_ID, LEVELS } from '../game/levels';
import { worldBoard, type WorldBoard } from '../game/online';
import { levelUnlocked, persist, recordsFor, save, vehicleUnlocked } from '../game/save';
import { VEHICLES, vehicleById, type Vehicle, type VehicleId } from '../game/vehicles';
import { LANG_NAMES, LANGS, currentLang, setLang, t, type TextKey } from '../i18n';
import { usingPad } from '../input/gamepad';
import { usingTouch } from '../input/touch';
import { ICONS } from './icons';

// Menús (P8) en HTML encima del canvas. Cada pantalla es una lista de filas: ↑ ↓ cambian de
// fila, ← → cambian el valor de la fila y Enter la activa. También van con ratón y con el dedo.
// Al pintar solo se toca lo que ha cambiado: así no se cortan las animaciones, la casilla del
// nombre no pierde lo escrito y pasar el ratón por encima no rehace la pantalla entera.

interface Row {
  html: () => string;
  left?: () => void;
  right?: () => void;
  enter?: () => void;
  disabled?: () => boolean;
  /** Clic en una tarjeta o pestaña de la fila (data-pick): la elige directamente. */
  pick?: (value: string) => void;
  cls?: string;
  /** Ayuda que sale debajo de las filas mientras esta está enfocada. */
  help?: () => string;
  /** Sonido al activarla (por defecto, el de elegir). */
  sound?: UiSoundKind;
}

/** Una pantalla del menú. */
interface Screen {
  /** Composición: title, select, options, records, how, loading, pause, results. */
  cls: string;
  title: () => string;
  /** Lo que va debajo del título: subtítulos, el logo, el dial de la radio... */
  head?: () => string;
  /** Antes de las filas. */
  body?: () => string;
  /** Después de las filas (en los resultados, en su columna). */
  after?: () => string;
  rows: Row[];
  focus?: number;
  back: (() => void) | null;
  /** Botón ‹ junto al título; la pausa y los resultados no lo llevan porque ya tienen sus filas. */
  backButton?: boolean;
  accent?: () => number;
  /** Estudio y jam abajo a la izquierda (solo en el título). */
  brand?: boolean;
}

export interface ResultsData {
  level: number;
  vehicle: VehicleId;
  finished: boolean;
  score: number;
  grade: string;
  stats: { perfect: number; good: number; fails: number; crashes: number };
  /** Cambios buenos entre todos los intentos (de 0 a 1). */
  accuracy: number;
  bestStreak: number;
  /** Tu mejor puntuación en este nivel y dificultad antes de esta partida (null si no había). */
  prevBest: number | null;
  unlocked: string[];
  newRecord: boolean;
  hasNext: boolean;
  /** Solo en el modo infinito: tiempo aguantado y hasta dónde llegó. */
  endless?: { time: string; lap: number; where: string };
}

/** Lo que enseña la pausa de la carrera en curso. */
export interface PauseInfo {
  level: number;
  vehicle: VehicleId;
  score: number;
  /** De 0 a 1 en los niveles; null en el infinito, que no tiene final. */
  progress: number | null;
  /** Tiempo jugado, para el infinito. */
  time: string;
}

export interface MenuActions {
  start(level: number, vehicle: VehicleId): void;
  resume(): void;
  restart(): void;
  quit(): void;
  /** Volumen, idioma o sacudida cambiados: hay que aplicarlos. */
  settingsChanged(): void;
  saveRecord(name: string): void;
  /** Enseña el vehículo en la carretera de fondo mientras se elige. */
  preview(vehicle: VehicleId): void;
  sound(kind: UiSoundKind): void;
}

const DIFFS: Difficulty[] = ['easy', 'normal', 'hard'];
const DIFF_DESC: Record<Difficulty, TextKey> = { easy: 'descEasy', normal: 'descNormal', hard: 'descHard' };
/** Frecuencia de cada emisora en el dial, solo de adorno (también sale en el cartel de la carrera). */
export const STATION_FREQ = ['88.1', '92.7', '97.3', '101.9', '106.5'];
const FREQ = STATION_FREQ;
const DEFAULT_ACCENT = 0xffb867;
const css = (hex: number): string => `#${hex.toString(16).padStart(6, '0')}`;
const cycle = <T>(list: T[], cur: T, d: number): T => list[(list.indexOf(cur) + d + list.length) % list.length];
const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** Niveles en orden y el modo infinito al final. */
const PLAY_IDS = [...LEVELS.map((l) => l.id), ENDLESS_ID];
const accentOf = (id: number): number => (id === ENDLESS_ID ? ENDLESS_ACCENT : LEVELS.find((l) => l.id === id)!.accent);
const levelName = (id: number): string => (id === ENDLESS_ID ? t('endless') : t(`level${id}` as TextKey));
const levelTag = (id: number): string => (id === ENDLESS_ID ? t('endless') : t('level', { n: id }));
/** «Nivel 2 · Carretera de costa», o solo «Modo infinito». */
const levelLine = (id: number): string => (id === ENDLESS_ID ? t('endless') : `${levelTag(id)} · ${levelName(id)}`);
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const kbd = (k: string, cls = ''): string => `<kbd${cls ? ` class="${cls}"` : ''}>${k}</kbd>`;
/** Botones del mando: redondos y con su color, como en el propio mando. */
const btn = (k: 'A' | 'B'): string => kbd(k, `btn ${k.toLowerCase()}`);
const chev = (d: -1 | 1): string => `<span class="m-arrow${d > 0 ? ' r' : ''}" data-dir="${d}">${ICONS.back}</span>`;
/** Etiqueta a la izquierda y valor con ‹ › a la derecha. */
const arrows = (label: string, value: string): string =>
  `<span class="m-label">${label}</span><span class="m-value">${chev(-1)}<span class="m-val">${value}</span>${chev(1)}</span>`;
/** Volumen en diez segmentos, como el de una radio de coche. */
const meter = (v: number): string =>
  `<span class="m-meter">${Array.from({ length: 10 }, (_, i) => `<i${i < Math.round(v * 10) ? ' class="on"' : ''}></i>`).join('')}</span><span class="m-num">${Math.round(v * 100)}%</span>`;
const toggle = (on: boolean): string => `<span class="m-switch${on ? ' on' : ''}"><i></i></span><span class="m-num">${on ? t('on') : t('off')}</span>`;
/** Tira de tarjetas con su título y ‹ › a los lados. */
const strip = (label: string, cards: string): string =>
  `<div class="m-strip-k">${label}</div><div class="m-strip">${chev(-1)}<div class="m-cards">${cards}</div>${chev(1)}</div>`;
/** Insignia de la nota (S, A, B, C) o del tiempo en el infinito. */
const badge = (grade: string): string => `<span class="m-badge g-${/^[SABC]$/.test(grade) ? grade : 'T'}">${esc(grade)}</span>`;

/** Ranking mundial de la pantalla de récords: el que se está pidiendo o el que llegó. */
interface WorldState {
  key: string;
  state: 'loading' | 'ok' | 'error';
  data?: WorldBoard;
}

/** Último HTML puesto en cada trozo de la pantalla, para no tocar lo que no ha cambiado. */
const painted = new WeakMap<Element, string>();
function patch(el: Element, html: string): boolean {
  if (painted.get(el) === html) return false;
  painted.set(el, html);
  el.innerHTML = html;
  return true;
}

export class Menus {
  active = false;
  private readonly el: HTMLDivElement;
  private readonly actions: MenuActions;
  private screen: Screen | null = null;
  private parts: Record<'head' | 'body' | 'rows' | 'after' | 'help' | 'brand' | 'legend', HTMLElement> | null = null;
  private focus = 0;
  private extraKey: ((e: KeyboardEvent) => boolean | 'pass') | null = null;
  private level = save.lastLevel;
  private vehicle: VehicleId = save.lastVehicle;
  private recordsLevel = 1;
  private recordsDiff: Difficulty = save.difficulty;
  private world: WorldState = { key: '', state: 'loading' };
  private pauseInfo: PauseInfo | null = null;
  /** Temporizador de la pantalla (los consejos de la carga). */
  private timer = 0;
  /** La fila enfocada se ha movido con teclas o mando: en el próximo pintado se trae a la vista. */
  private reveal = false;

  constructor(container: HTMLElement, actions: MenuActions) {
    this.actions = actions;
    this.el = document.createElement('div');
    this.el.className = 'menu hidden';
    container.appendChild(this.el);
    this.el.addEventListener('click', (e) => this.click(e));
    this.el.addEventListener('mousemove', (e) => {
      const row = (e.target as HTMLElement).closest<HTMLElement>('.m-row');
      if (row && Number(row.dataset.i) !== this.focus) {
        this.focus = Number(row.dataset.i);
        this.render();
      }
    });
    document.addEventListener('fullscreenchange', () => this.render());
  }

  hide(): void {
    this.active = false;
    this.stopTimer();
    this.el.classList.add('hidden');
  }

  /** Teclado (y el mando, que llega como teclas). Devuelve true si la tecla era del menú. */
  key(e: KeyboardEvent): boolean {
    if (!this.active || !this.screen) return false;
    if (this.extraKey) {
      const r = this.extraKey(e);
      if (r === 'pass') return false;
      if (r) {
        this.render();
        return true;
      }
    }
    const row = this.screen.rows[this.focus];
    switch (e.code) {
      case 'ArrowUp':
      case 'KeyW':
        this.move(-1);
        break;
      case 'ArrowDown':
      case 'KeyS':
        this.move(1);
        break;
      case 'ArrowLeft':
      case 'KeyA':
        this.change(row, -1);
        break;
      case 'ArrowRight':
      case 'KeyD':
        this.change(row, 1);
        break;
      case 'Enter':
      case 'NumpadEnter':
      case 'Space':
        this.activate();
        break;
      case 'Escape':
      case 'Backspace':
        this.goBack();
        break;
      default:
        return false;
    }
    this.reveal = true;
    this.render();
    return true;
  }

  // ---------- Pantallas ----------

  title(focus = 0): void {
    this.actions.preview(save.lastVehicle);
    this.open({
      cls: 'title',
      title: () => '',
      head: () =>
        `<div class="m-logo"><div class="m-word" aria-label="Stretto">STRETTO</div><div class="m-tag">${t('tagline')}</div></div>
        <div class="m-onair"><span class="m-eq" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><b>Night Shift FM</b></div>`,
      rows: [
        { html: () => `${ICONS.play}<span class="m-label">${t('menuPlay')}</span>`, enter: () => this.select(), cls: 'primary' },
        { html: () => `${ICONS.sliders}<span class="m-label">${t('menuOptions')}</span>`, enter: () => this.options('title') },
        { html: () => `${ICONS.trophy}<span class="m-label">${t('menuRecords')}</span>`, enter: () => this.records() },
        { html: () => `${ICONS.help}<span class="m-label">${t('menuHowTo')}</span>`, enter: () => this.howTo('title') },
      ],
      focus,
      back: null,
      brand: true,
    });
  }

  select(): void {
    const vehicleIds = VEHICLES.map((v) => v.id);
    const setVehicle = (v: VehicleId) => {
      this.vehicle = v;
      this.actions.preview(v);
    };
    this.open({
      cls: 'select',
      title: () => t('selectTitle'),
      rows: [
        // Las tarjetas son el propio selector: ← → recorren la tira, un clic elige y Enter
        // pasa a la fila siguiente, como quien va rellenando un formulario.
        {
          html: () => strip(t('pickLevel'), this.levelCards()),
          left: () => (this.level = cycle(PLAY_IDS, this.level, -1)),
          right: () => (this.level = cycle(PLAY_IDS, this.level, 1)),
          pick: (v) => (this.level = Number(v)),
          enter: () => this.focus++,
          sound: 'move',
          cls: 'strip',
        },
        {
          html: () => strip(t('vehicle'), this.vehicleCards()),
          left: () => setVehicle(cycle(vehicleIds, this.vehicle, -1)),
          right: () => setVehicle(cycle(vehicleIds, this.vehicle, 1)),
          pick: (v) => setVehicle(v as VehicleId),
          enter: () => this.focus++,
          sound: 'move',
          cls: 'strip',
        },
        {
          html: () => arrows(t('difficulty'), t(save.difficulty)),
          left: () => this.changeDifficulty(-1),
          right: () => this.changeDifficulty(1),
          enter: () => this.focus++,
          sound: 'move',
          help: () => `${t(DIFF_DESC[save.difficulty])} ${t('diffNote')}`,
          cls: 'opt',
        },
        {
          html: () => {
            const why = !levelUnlocked(this.level)
              ? t('unlockLevel', { n: this.level - 1 })
              : !vehicleUnlocked(this.vehicle)
                ? t('unlockLevel', { n: vehicleById(this.vehicle).unlockAfter })
                : '';
            return `<span class="m-cta">${ICONS.play}<span>${t('start')}</span></span>${why ? `<span class="m-why">${ICONS.lock}${why}</span>` : ''}`;
          },
          disabled: () => !levelUnlocked(this.level) || !vehicleUnlocked(this.vehicle),
          enter: () => {
            save.lastLevel = this.level;
            save.lastVehicle = this.vehicle;
            persist();
            this.actions.start(this.level, this.vehicle);
          },
          sound: 'start',
          cls: 'go',
        },
      ],
      focus: 3,
      back: () => this.title(0),
      backButton: true,
      accent: () => accentOf(this.level),
    });
    this.actions.preview(this.vehicle);
  }

  /** Opciones desde el título o desde la pausa (ahí sin dificultad: la carrera ya va con una). */
  options(from: 'title' | 'pause'): void {
    const rows: Row[] = [
      {
        html: () => arrows(t('language'), LANG_NAMES[currentLang()]),
        left: () => this.changeLang(-1),
        right: () => this.changeLang(1),
      },
      {
        html: () => arrows(t('musicVolume'), meter(save.musicVolume)),
        left: () => this.changeVolume('musicVolume', -0.1),
        right: () => this.changeVolume('musicVolume', 0.1),
      },
      {
        // El clic de cambiar suena ya con el volumen nuevo: sirve de muestra.
        html: () => arrows(t('sfxVolume'), meter(save.sfxVolume)),
        left: () => this.changeVolume('sfxVolume', -0.1),
        right: () => this.changeVolume('sfxVolume', 0.1),
      },
    ];
    if (from === 'title')
      rows.push({
        html: () => arrows(t('difficulty'), t(save.difficulty)),
        left: () => this.changeDifficulty(-1),
        right: () => this.changeDifficulty(1),
        help: () => `${t(DIFF_DESC[save.difficulty])} ${t('diffNote')}`,
      });
    rows.push({
      html: () => arrows(t('shake'), toggle(save.shake)),
      left: () => this.toggleShake(),
      right: () => this.toggleShake(),
      help: () => t('descShake'),
    });
    // Solo donde el navegador deja (en itch.io, si el marco lo permite; en el iPhone, no).
    if (document.fullscreenEnabled)
      rows.push({
        html: () => arrows(t('fullscreen'), toggle(!!document.fullscreenElement)),
        left: () => this.toggleFullscreen(),
        right: () => this.toggleFullscreen(),
      });
    this.open({
      cls: 'options',
      title: () => t('optionsTitle'),
      rows,
      back: () => (from === 'pause' && this.pauseInfo ? this.pause(this.pauseInfo, 3) : this.title(1)),
      backButton: true,
    });
  }

  howTo(from: 'title' | 'pause'): void {
    this.open({
      cls: 'how',
      title: () => t('menuHowTo'),
      body: () => this.howBody(),
      rows: [],
      back: () => (from === 'pause' && this.pauseInfo ? this.pause(this.pauseInfo, 2) : this.title(3)),
      backButton: true,
    });
  }

  records(): void {
    // Se abre en lo último que se ha elegido para jugar, con la dificultad de las opciones.
    this.recordsLevel = this.level;
    this.recordsDiff = save.difficulty;
    const setLevel = (id: number) => {
      this.recordsLevel = id;
      this.loadWorld();
    };
    const setDiff = (d: Difficulty) => {
      this.recordsDiff = d;
      this.loadWorld();
    };
    this.open({
      cls: 'records',
      title: () => t('recordsTitle'),
      rows: [
        {
          html: () =>
            `<span class="m-label">${t('pickLevel')}</span><span class="m-tabs">${PLAY_IDS.map(
              (id) =>
                `<span class="m-tab${id === this.recordsLevel ? ' sel' : ''}${id === ENDLESS_ID ? ' inf' : ''}" data-pick="${id}" style="--accent:${css(accentOf(id))}">${id === ENDLESS_ID ? '∞' : id}</span>`,
            ).join('')}</span><span class="m-tabname">${levelName(this.recordsLevel)}</span>`,
          left: () => setLevel(cycle(PLAY_IDS, this.recordsLevel, -1)),
          right: () => setLevel(cycle(PLAY_IDS, this.recordsLevel, 1)),
          pick: (v) => setLevel(Number(v)),
          cls: 'tabs',
        },
        {
          html: () =>
            `<span class="m-label">${t('difficulty')}</span><span class="m-tabs">${DIFFS.map(
              (d) => `<span class="m-tab wide${d === this.recordsDiff ? ' sel' : ''}" data-pick="${d}">${t(d)}</span>`,
            ).join('')}</span>`,
          left: () => setDiff(cycle(DIFFS, this.recordsDiff, -1)),
          right: () => setDiff(cycle(DIFFS, this.recordsDiff, 1)),
          pick: (v) => setDiff(v as Difficulty),
          cls: 'tabs',
        },
      ],
      after: this.recordsBody,
      back: () => this.title(2),
      backButton: true,
      accent: () => accentOf(this.recordsLevel),
    });
    this.loadWorld();
  }

  /** Mientras se descargan las pistas de la canción: el dial buscando la emisora y un consejo. */
  loading(level: number, cancel: () => void): void {
    let tip = Math.floor(Math.random() * 6) + 1;
    const station =
      level === ENDLESS_ID
        ? `<span class="m-freq">FM</span>${t('endlessDesc')}`
        : `<span class="m-freq">${FREQ[level - 1]} FM</span>${t(`genre${level}` as TextKey)} · ${t('bpm', { n: LEVELS[level - 1].song.bpm })}`;
    // La aguja se para en la frecuencia de la emisora (en el infinito, en medio del dial).
    const at = level === ENDLESS_ID ? 50 : 12 + (level - 1) * 19;
    this.open({
      cls: 'loading',
      title: () => '',
      head: () =>
        `<div class="m-tune" style="--at:${at}%">
          <div class="m-dial" aria-hidden="true"><div class="m-dial-nums">${['88', '92', '96', '100', '104', '108'].map((n) => `<span>${n}</span>`).join('')}</div><div class="m-dial-needle"></div></div>
          <div class="m-tune-k">${level === ENDLESS_ID ? 'Night Shift FM' : levelTag(level)}</div>
          <div class="m-tune-t">${levelName(level)}</div>
          <div class="m-tune-s">${station}</div>
          <div class="m-tune-l"><span class="m-dots" aria-hidden="true"><i></i><i></i><i></i></span>${t('loading')}</div>
        </div>`,
      body: () => `<div class="m-tip"><b>${t('tip')}</b><span>${t(`tip${tip}` as TextKey)}</span></div>`,
      rows: [],
      back: cancel,
      backButton: true,
      accent: () => accentOf(level),
    });
    this.timer = window.setInterval(() => {
      tip = (tip % 6) + 1;
      this.render();
    }, 5000);
  }

  pause(info: PauseInfo, focus = 0): void {
    this.pauseInfo = info;
    this.open({
      cls: 'pause',
      title: () => t('paused'),
      head: () => `<div class="m-kicker">${levelLine(info.level)} · ${t(info.vehicle)}</div>`,
      body: () =>
        `<div class="m-info">
          <div class="m-info-c"><span>${t('score')}</span><b>${info.score.toLocaleString()}</b></div>
          ${
            info.progress === null
              ? `<div class="m-info-c"><span>${t('colTime')}</span><b>${info.time}</b></div>`
              : `<div class="m-info-p"><div class="m-prog"><i style="width:${Math.round(info.progress * 100)}%"></i></div><span>${Math.round(info.progress * 100)}%</span></div>`
          }
        </div>`,
      rows: [
        { html: () => `${ICONS.play}<span class="m-label">${t('resume')}</span>`, enter: () => this.actions.resume(), cls: 'primary' },
        { html: () => `${ICONS.restart}<span class="m-label">${t('restart')}</span>`, enter: () => this.actions.restart(), sound: 'start' },
        { html: () => `${ICONS.help}<span class="m-label">${t('menuHowTo')}</span>`, enter: () => this.howTo('pause') },
        { html: () => `${ICONS.sliders}<span class="m-label">${t('menuOptions')}</span>`, enter: () => this.options('pause') },
        { html: () => `${ICONS.home}<span class="m-label">${t('quit')}</span>`, enter: () => this.actions.quit(), sound: 'back' },
      ],
      focus,
      back: () => this.actions.resume(),
      accent: () => accentOf(info.level),
    });
  }

  results(d: ResultsData): void {
    const validName = (n: string) => /^[\p{L}\p{N} _.-]{3,12}$/u.test(n);
    // El nombre se pide solo la primera vez; luego cada récord se guarda con él sin preguntar.
    let naming = d.newRecord && !validName(save.name);
    let saved = false;
    if (d.newRecord && !naming) {
      this.actions.saveRecord(save.name);
      saved = true;
    }
    /** Guarda el nombre escrito en la casilla, si es válido. */
    const commit = (): boolean => {
      if (!naming) return false;
      const name = (this.el.querySelector<HTMLInputElement>('.m-name')?.value ?? '').trim();
      if (!validName(name)) return false;
      save.name = name;
      this.actions.saveRecord(name);
      naming = false;
      saved = true;
      this.extraKey = null;
      this.actions.sound('pick');
      return true;
    };
    // Salir con el ratón también guarda lo escrito, aunque no se haya pulsado Enter.
    // Tras pasar el nivel, lo primero que se ofrece es seguir; si no, repetir.
    const onward = d.finished && d.hasNext;
    const rows: Row[] = [
      {
        html: () => `${ICONS.restart}<span class="m-label">${t('retry')}</span>`,
        enter: () => {
          commit();
          this.actions.restart();
        },
        sound: 'start',
        cls: onward ? '' : 'primary',
      },
    ];
    if (d.hasNext) {
      const next: Row = {
        html: () => `${ICONS.next}<span class="m-label">${t('nextLevel')}</span>`,
        enter: () => {
          commit();
          this.level = d.level + 1;
          this.select();
        },
        cls: onward ? 'primary' : '',
      };
      if (onward) rows.unshift(next);
      else rows.push(next);
    }
    rows.push({
      html: () => `${ICONS.home}<span class="m-label">${t('toMenu')}</span>`,
      enter: () => {
        commit();
        this.actions.quit();
      },
      sound: 'back',
    });
    const s = d.stats;
    const best =
      d.prevBest === null || d.score <= 0
        ? ''
        : d.score > d.prevBest
          ? `<div class="m-best up">${t('yourBest', { score: d.prevBest.toLocaleString() })} <b>+${(d.score - d.prevBest).toLocaleString()}</b></div>`
          : `<div class="m-best">${t('yourBest', { score: d.prevBest.toLocaleString() })}</div>`;
    const hero = d.endless
      ? `<div class="m-hero"><div class="m-time">${d.endless.time}</div><div class="m-score"><span>${t('score')}</span><b data-count="${d.score}">${d.score.toLocaleString()}</b>${best}</div></div>
         <div class="m-reach">${t('survived', { time: d.endless.time })} · ${t('reached', { lap: d.endless.lap, where: d.endless.where })}</div>`
      : `<div class="m-hero">${d.finished ? `<div class="m-grade g-${d.grade}"><span>${d.grade}</span></div>` : ''}<div class="m-score"><span>${t('score')}</span><b data-count="${d.score}">${d.score.toLocaleString()}</b>${best}</div></div>`;
    const tiles = (
      [
        [s.perfect, 'perfects', 'perfect'],
        [s.good, 'goods', 'good'],
        [s.fails, 'fails', 'bad'],
        [s.crashes, 'crashes', 'bad'],
        [`${Math.round(d.accuracy * 100)}%`, 'accuracy', ''],
        [d.bestStreak, 'bestStreak', ''],
      ] as const
    )
      .map(([n, k, cls]) => `<div class="m-stat ${cls}"><b>${typeof n === 'number' ? n.toLocaleString() : n}</b><span>${t(k)}</span></div>`)
      .join('');
    const unlocks = d.unlocked.length
      ? `<div class="m-unlocks">${d.unlocked.map((u) => `<div class="m-unlock">${ICONS.unlock}<span>${t('unlocked', { what: u })}</span></div>`).join('')}</div>`
      : '';
    this.open({
      cls: 'results',
      title: () => (d.finished ? t('finished') : t('stalled')),
      head: () => `<div class="m-kicker">${levelLine(d.level)} · ${t(d.vehicle)} · ${t(save.difficulty)}</div>`,
      body: () => `<div class="m-result">${hero}<div class="m-tally">${tiles}</div>${unlocks}</div>`,
      // El nombre va aparte: al guardarlo no se rehace (ni se vuelve a animar) el resto.
      after: () =>
        naming
          ? `<label class="m-record">${ICONS.star}<span>${t('newRecord')}</span><input class="m-name" maxlength="12" value="${esc(save.name)}" placeholder="${t('enterName')}" autocomplete="off" spellcheck="false"></label>`
          : saved
            ? `<div class="m-record">${ICONS.star}<span>${t('newRecord')}</span><b>${esc(save.name)}</b></div>`
            : '',
      rows,
      // También con el ‹ de la pantalla táctil se guarda lo escrito.
      back: () => {
        commit();
        this.actions.quit();
      },
      accent: () => accentOf(d.level),
    });
    this.countUp();
    if (naming) {
      this.extraKey = (e) => {
        // El teclado del móvil (Android) suele mandar el Enter sin `code`.
        if (e.code === 'Enter' || e.code === 'NumpadEnter' || e.key === 'Enter') {
          if (commit()) return true;
          // Sin nada escrito (o con mando, que no escribe), Enter hace lo de la opción marcada, como
          // un clic: antes se quedaba esperando el nombre y parecía que Enter no funcionaba.
          const typed = (this.el.querySelector<HTMLInputElement>('.m-name')?.value ?? '').trim();
          if (!typed || usingPad()) {
            naming = false;
            this.extraKey = null;
            return false;
          }
          this.actions.sound('deny');
          return true;
        }
        if (e.code === 'Escape') {
          naming = false;
          this.extraKey = null;
          return true;
        }
        // ↑ ↓ siguen moviendo por las opciones; el resto de teclas (WASD incluidas) son para escribir.
        if (e.code === 'ArrowUp' || e.code === 'ArrowDown') return false;
        return 'pass';
      };
      this.render();
      this.el.querySelector<HTMLInputElement>('.m-name')?.focus();
    }
  }

  // ---------- Piezas ----------

  /** El número del nivel es lo que se lee primero, en el color de acento del nivel. */
  private levelCards(): string {
    return `${LEVELS.map((l) => {
      const open = levelUnlocked(l.id);
      const best = recordsFor(l.id, save.difficulty)[0];
      const foot = !open
        ? `<span class="m-lock">${ICONS.lock}${t('unlockLevel', { n: l.id - 1 })}</span>`
        : best
          ? `${badge(best.grade)}<span>${best.score.toLocaleString()}</span>`
          : `<span class="m-none">${t('noBest')}</span>`;
      return `<div class="m-card lvl${l.id === this.level ? ' sel' : ''}${open ? '' : ' locked'}" data-pick="${l.id}" style="--accent:${css(l.accent)}">
        <div class="m-card-top"><span class="m-card-n">${l.id}</span><span class="m-freq">${FREQ[l.id - 1]}</span></div>
        <div class="m-card-t">${t(`level${l.id}` as TextKey)}</div>
        <div class="m-card-s">${t(`genre${l.id}` as TextKey)}</div>
        <div class="m-card-s2">${t('bpm', { n: l.song.bpm })} · ${t('lanes', { n: l.lanes })}</div>
        <div class="m-card-f">${foot}</div></div>`;
    }).join('')}${this.endlessCard()}`;
  }

  private endlessCard(): string {
    const best = recordsFor(ENDLESS_ID, save.difficulty)[0];
    const bpms = LEVELS.map((l) => l.song.bpm);
    const lanes = LEVELS.map((l) => l.lanes);
    return `<div class="m-card lvl${this.level === ENDLESS_ID ? ' sel' : ''}" data-pick="${ENDLESS_ID}" style="--accent:${css(ENDLESS_ACCENT)}">
        <div class="m-card-top"><span class="m-card-n inf">∞</span><span class="m-freq">FM</span></div>
        <div class="m-card-t">${t('endless')}</div>
        <div class="m-card-s">${t('bpm', { n: `${Math.min(...bpms)}–${Math.max(...bpms)}` })}</div>
        <div class="m-card-s2">${t('lanes', { n: `${Math.min(...lanes)}–${Math.max(...lanes)}` })}</div>
        <div class="m-card-f">${best ? `${badge(best.grade)}<span>${best.score.toLocaleString()}</span>` : `<span class="m-none">${t('noBest')}</span>`}</div></div>`;
  }

  /** Cada rasgo en una barra (más llena, más fácil) y con su palabra al lado. */
  private vehicleCards(): string {
    const bar = (k: TextKey, v: number, word: TextKey) =>
      `<dt>${t(k)}</dt><dd><span class="m-bar"><i style="width:${Math.round(v * 100)}%"></i></span><span>${t(word)}</span></dd>`;
    const traits = (v: Vehicle) => {
      const w = v.traits.window;
      const l = v.traits.lane;
      const e = v.traits.engine;
      return `<dl class="m-traits">
        ${bar('statWindow', { narrow: 1, medium: 2, wide: 3 }[w] / 3, w)}
        ${bar('statLane', { slow: 1, normal: 2, fast: 3, veryFast: 4 }[l] / 4, l === 'normal' ? 'normalSpeed' : l)}
        ${bar('statEngine', { fragile: 1, normal: 2, tough: 3 }[e] / 3, e === 'normal' ? 'normalEngine' : e)}
      </dl>`;
    };
    return VEHICLES.map((v) => {
      const open = vehicleUnlocked(v.id);
      return `<div class="m-card car${v.id === this.vehicle ? ' sel' : ''}${open ? '' : ' locked'}" data-pick="${v.id}">
        <div class="m-card-top"><span class="m-card-t">${t(v.id)}</span><span class="m-chip">${t('gears', { n: v.gears })}</span></div>
        ${traits(v)}
        ${open ? '' : `<div class="m-card-f"><span class="m-lock">${ICONS.lock}${t('unlockLevel', { n: v.unlockAfter })}</span></div>`}</div>`;
    }).join('');
  }

  /** Cómo se juega: cada regla con su dibujo y, si tiene, los mandos del aparato que se usa. */
  private howBody(): string {
    const dev = usingTouch() ? 'touch' : usingPad() ? 'pad' : 'keys';
    const tb = (cls: string) => `<span class="m-tb ${cls}">${ICONS.arrow}</span>`;
    const keys = {
      keys: {
        up: `${kbd('Shift<small>R</small>', 'wide')}${kbd('↑', 'sym')}${kbd('W')}`,
        down: `${kbd('Shift<small>L</small>', 'wide')}${kbd('↓', 'sym')}${kbd('S')}`,
        lane: `${kbd('←', 'sym')}${kbd('→', 'sym')}${kbd('A')}${kbd('D')}`,
      },
      pad: {
        up: `${kbd('RB', 'sh')}${kbd('RT', 'sh')}`,
        down: `${kbd('LB', 'sh')}${kbd('LT', 'sh')}`,
        lane: `<span class="m-padic">${ICONS.dpad}</span><span class="m-padic">${ICONS.stick}</span>`,
      },
      touch: { up: tb('up'), down: tb('down'), lane: `${tb('left')}${tb('right')}` },
    }[dev];
    const item = (cls: string, visual: string, title: TextKey, desc: TextKey, k = '') =>
      `<div class="m-how-i ${cls}"><div class="m-how-v" aria-hidden="true">${visual}</div><div class="m-how-x"><b>${t(title)}</b><p>${t(desc)}</p>${k ? `<div class="m-keys">${k}</div>` : ''}</div></div>`;
    return `<div class="m-how">${[
      item('up', `<span class="m-line">${ICONS.arrow}</span>`, 'howUpT', 'howUpD', keys.up),
      item('down', `<span class="m-line">${ICONS.arrow}</span>`, 'howDownT', 'howDownD', keys.down),
      item('lane', '<span class="m-lanes"><i></i><i class="car"></i><i></i></span>', 'howLaneT', 'howLaneD', keys.lane),
      item('streak', '<span class="m-mult">×2</span><span class="m-pips"><i class="on"></i><i class="on"></i><i class="on"></i><i></i><i></i></span>', 'howStreakT', 'howStreakD'),
      item('engine', '<span class="m-eng"><i></i></span>', 'howEngineT', 'howEngineD'),
      item('pick', '<span class="m-gems"><i class="nitro"></i><i class="repair"></i><i class="points"></i><i class="mult"></i></span>', 'howPickT', 'howPickD'),
    ].join('')}</div>`;
  }

  /** Pide el ranking mundial del nivel y dificultad que se ven, y repinta al llegar. */
  private loadWorld(): void {
    const key = `${this.recordsLevel}-${this.recordsDiff}`;
    this.world = { key, state: 'loading' };
    worldBoard(this.recordsLevel, this.recordsDiff).then(
      (data) => this.worldArrived(key, { key, state: 'ok', data }),
      () => this.worldArrived(key, { key, state: 'error' }),
    );
  }

  private worldArrived(key: string, w: WorldState): void {
    if (this.world.key !== key) return;
    this.world = w;
    if (this.active && this.screen?.cls === 'records') this.render();
  }

  /** Ranking mundial (P7); sin conexión, los récords de este navegador con un aviso. */
  private recordsBody = (): string => {
    const w = this.world;
    const head = `<thead><tr><th>#</th><th>${t('colName')}</th><th class="v">${t('vehicle')}</th><th>${this.recordsLevel === ENDLESS_ID ? t('colTime') : t('grade')}</th><th>${t('score')}</th></tr></thead>`;
    const row = (rank: number, r: { name: string; vehicle: VehicleId; grade: string; score: number }, mine = false, pin = false) =>
      `<tr class="${mine ? 'm-me' : ''}${pin ? ' m-pin' : ''}"><td><span class="m-rank${rank <= 3 ? ` r${rank}` : ''}">${rank.toLocaleString()}</span></td><td>${esc(r.name)}${mine ? ` <span class="m-you">${t('you')}</span>` : ''}</td><td class="v">${t(r.vehicle)}</td><td>${badge(r.grade)}</td><td>${r.score.toLocaleString()}</td></tr>`;
    const table = (rows: string[]) => `<div class="m-scroll"><table class="m-table">${head}<tbody>${rows.join('')}</tbody></table></div>`;
    if (w.state === 'loading')
      return `<div class="m-board-k">${ICONS.globe}${t('worldTitle')}</div><div class="m-empty"><span class="m-dots" aria-hidden="true"><i></i><i></i><i></i></span>${t('worldLoading')}</div>`;
    if (w.state === 'error') {
      const list = recordsFor(this.recordsLevel, this.recordsDiff);
      const note = `<div class="m-board-k off">${ICONS.offline}${t('worldOffline')}</div>`;
      if (!list.length) return `${note}<div class="m-empty">${t('noRecords')}</div>`;
      return `${note}${table(list.map((r, i) => row(i + 1, r)))}`;
    }
    const { top, me } = w.data!;
    const k = `<div class="m-board-k">${ICONS.globe}${t('worldTitle')}</div>`;
    if (!top.length && !me) return `${k}<div class="m-empty">${t('noRecords')}</div>`;
    const rows = top.map((r, i) => row(i + 1, r, r.mine));
    if (me) {
      if (top.length) rows.push(`<tr class="m-gap"><td></td><td colspan="4">···</td></tr>`);
      // Si la tabla no cabe (un móvil en horizontal), se desplaza y tu fila se queda abajo a la vista.
      rows.push(row(me.rank, me.entry, true, true));
    }
    return `${k}${table(rows)}`;
  };

  private changeLang(d: number): void {
    const next = cycle(LANGS, currentLang(), d);
    setLang(next);
    save.lang = next;
    persist();
    this.actions.settingsChanged();
  }

  private changeVolume(key: 'musicVolume' | 'sfxVolume', d: number): void {
    save[key] = Math.round(Math.min(1, Math.max(0, save[key] + d)) * 10) / 10;
    persist();
    this.actions.settingsChanged();
  }

  private changeDifficulty(d: number): void {
    save.difficulty = cycle(DIFFS, save.difficulty, d);
    persist();
  }

  private toggleShake(): void {
    save.shake = !save.shake;
    persist();
    this.actions.settingsChanged();
  }

  private toggleFullscreen(): void {
    // Con mando la petición no viene de una tecla de verdad y el navegador la rechaza: no pasa nada.
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen().catch(() => undefined);
  }

  // ---------- Navegación ----------

  private move(d: number): void {
    const rows = this.screen?.rows ?? [];
    if (rows.length < 2) return;
    this.focus = (this.focus + d + rows.length) % rows.length;
    this.actions.sound('move');
  }

  private change(row: Row | undefined, d: -1 | 1): void {
    const fn = d < 0 ? row?.left : row?.right;
    if (!fn) return;
    fn();
    this.actions.sound('change');
  }

  private activate(): void {
    const row = this.screen?.rows[this.focus];
    if (!row) return;
    if (row.disabled?.()) {
      this.actions.sound('deny');
      return;
    }
    if (row.enter) {
      this.actions.sound(row.sound ?? 'pick');
      row.enter();
    } else this.change(row, 1);
  }

  private goBack(): void {
    const back = this.screen?.back;
    if (!back) return;
    this.actions.sound('back');
    back();
  }

  private click(e: MouseEvent): void {
    if (!this.screen) return;
    const target = e.target as HTMLElement;
    const act = target.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (act === 'back') {
      this.goBack();
      this.render();
      return;
    }
    if (act === 'pick') {
      this.activate();
      this.render();
      return;
    }
    const rowEl = target.closest<HTMLElement>('.m-row');
    if (!rowEl || target.closest('input')) return;
    this.focus = Number(rowEl.dataset.i);
    const r = this.screen.rows[this.focus];
    const dir = target.closest<HTMLElement>('[data-dir]')?.dataset.dir;
    const pick = target.closest<HTMLElement>('[data-pick]')?.dataset.pick;
    if (dir) this.change(r, dir === '-1' ? -1 : 1);
    else if (pick !== undefined && r.pick) {
      r.pick(pick);
      this.actions.sound('change');
    } else if (!r.pick) this.activate();
    this.render();
  }

  private stopTimer(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
  }

  /** Puntos de los resultados contando desde 0. */
  private countUp(): void {
    const els = [...this.el.querySelectorAll<HTMLElement>('[data-count]')];
    if (!els.length || calm.matches) return;
    const start = performance.now() + 300;
    const step = (now: number) => {
      let running = false;
      for (const el of els) {
        if (!el.isConnected) continue;
        const k = Math.min(1, Math.max(0, (now - start) / 1000));
        el.textContent = Math.round(Number(el.dataset.count) * (1 - Math.pow(1 - k, 3))).toLocaleString();
        if (k < 1) running = true;
      }
      if (running) requestAnimationFrame(step);
    };
    for (const el of els) el.textContent = '0';
    requestAnimationFrame(step);
  }

  private open(screen: Screen): void {
    this.stopTimer();
    this.active = true;
    this.screen = screen;
    this.focus = Math.min(screen.focus ?? 0, Math.max(0, screen.rows.length - 1));
    this.extraKey = null;
    this.el.className = `menu ${screen.cls}`;
    // Pantalla nueva: piezas nuevas (así la entrada se anima) y desde arriba, con su fila a la vista.
    this.el.innerHTML = `<div class="m-frame"><div class="m-panel">
        <div class="m-head"></div><div class="m-body"></div><div class="m-rows"></div><div class="m-after"></div><div class="m-help"></div>
      </div></div><div class="m-foot"><div class="m-brand"></div><div class="m-legend"></div></div>`;
    const q = (c: string) => this.el.querySelector<HTMLElement>(`.m-${c}`)!;
    this.parts = { head: q('head'), body: q('body'), rows: q('rows'), after: q('after'), help: q('help'), brand: q('brand'), legend: q('legend') };
    this.el.scrollTop = 0;
    this.reveal = true;
    this.render();
  }

  private render(): void {
    const s = this.screen;
    const p = this.parts;
    if (!this.active || !s || !p) return;
    this.el.style.setProperty('--accent', css(s.accent?.() ?? DEFAULT_ACCENT));
    const title = s.title();
    const bar =
      title || s.backButton
        ? `<div class="m-titlebar">${s.backButton ? `<span class="m-back" data-act="back" role="button" aria-label="${t('navBack')}">${ICONS.back}</span>` : ''}${title ? `<h2>${title}</h2>` : ''}</div>`
        : '';
    patch(p.head, `${bar}${s.head?.() ?? ''}`);
    patch(p.body, s.body?.() ?? '');
    patch(p.after, s.after?.() ?? '');
    if (p.rows.children.length !== s.rows.length) p.rows.innerHTML = s.rows.map((_, i) => `<div class="m-row" data-i="${i}"></div>`).join('');
    s.rows.forEach((r, i) => {
      const el = p.rows.children[i] as HTMLElement;
      el.className = `m-row${r.cls ? ` ${r.cls}` : ''}${i === this.focus ? ' focus' : ''}${r.disabled?.() ? ' disabled' : ''}`;
      // En una tira, la tarjeta elegida se trae al centro si la tira no cabe y se desplaza.
      if (patch(el, r.html())) for (const sel of el.querySelectorAll<HTMLElement>('.m-cards > .sel')) center(sel);
    });
    const help = s.rows[this.focus]?.help?.() ?? '';
    patch(p.help, help);
    p.help.classList.toggle('on', help !== '');
    patch(p.brand, s.brand ? 'Astro Arcade · Game Off 2026' : '');
    patch(p.legend, this.legend());
    // En una pantalla baja la fila enfocada puede quedar fuera; con el ratón no se mueve nada, para
    // que el menú no se desplace solo bajo el puntero.
    if (this.reveal) {
      this.reveal = false;
      p.rows.querySelector('.m-row.focus')?.scrollIntoView({ block: 'nearest' });
    }
  }

  /** Teclas que sirven ahora mismo, siempre en la misma esquina; con el ratón también se pulsan. */
  private legend(): string {
    // Con el dedo no hay teclas que enseñar: para volver está el ‹ junto al título.
    if (usingTouch() || !this.screen) return '';
    const s = this.screen;
    const row = s.rows[this.focus];
    const pad = usingPad();
    const item = (caps: string, label: string, act = '') =>
      `<span class="m-key${act ? ' act' : ''}"${act ? ` data-act="${act}" role="button"` : ''}>${caps}<span>${label}</span></span>`;
    const keys: string[] = [];
    if (s.rows.length > 1) keys.push(item(kbd('↑', 'sym') + kbd('↓', 'sym'), t('navMove')));
    if (row?.left) keys.push(item(kbd('←', 'sym') + kbd('→', 'sym'), t('navChange')));
    if (row?.enter && !row.disabled?.()) keys.push(item(pad ? btn('A') : kbd('Enter'), t('navPick'), 'pick'));
    if (s.back) keys.push(item(pad ? btn('B') : kbd('Esc'), t('navBack'), 'back'));
    return keys.join('');
  }
}

/** Centra una tarjeta en su tira, sin mover nada más de la página. */
function center(card: HTMLElement): void {
  const box = card.parentElement!;
  if (box.scrollWidth <= box.clientWidth) return;
  box.scrollLeft = card.offsetLeft - (box.clientWidth - card.offsetWidth) / 2;
}
