import './style.css';
import { AudioClock } from './audio/clock';
import { EndlessMusic, loadStyle } from './audio/endless';
import { Mixer } from './audio/mixer';
import { Music } from './audio/music';
import { StemMusic, dropStems, loadStems, type MusicPlayer, type StemBuffers } from './audio/stems';
import { ENGINES, Sfx } from './audio/sfx';
import { UiSound } from './audio/ui';
import { LAYERS, PICKUPS, TRAFFIC, WORLD, type Difficulty, type PickupKind } from './config';
import { EndlessTimeline, LAP, stationSpans, type Station } from './game/endless';
import { ENDLESS_ID, LEVELS, type LevelDef } from './game/levels';
import { Race, type Cue, type RaceEvent } from './game/race';
import { Approach, writeTraffic, type TrafficGroup, type TrafficSpan } from './game/trafficChart';
import { flushScores, submitScore } from './game/online';
import { addRecord, levelUnlocked, markPassed, qualifies, recordsFor, save, vehicleUnlocked } from './game/save';
import { barDuration, sectionAt } from './game/song';
import { VEHICLES, vehicleById, type Vehicle, type VehicleId } from './game/vehicles';
import { setLang, t, type TextKey } from './i18n';
import { startGamepad, usingPad } from './input/gamepad';
import { usingTouch, watchTouch } from './input/touch';
import { playBoot } from './ui/boot';
import { Hud } from './ui/hud';
import { Menus, STATION_FREQ, type PauseInfo } from './ui/menus';
import { TouchPad, type PadAction } from './ui/touchpad';
import { PlayerCar } from './world/car';
import { CueLines } from './world/cues';
import { Pickups } from './world/pickups';
import { Road } from './world/road';
import { SceneryView } from './world/scenery';
import { loadAllProps, loadProps, neonMaterial } from './world/props';
import { bendObject, curve } from './world/curve';
import { Stage } from './world/stage';
import { Traffic } from './world/traffic';

// Director del juego: menús, carrera, pausa y resultados.

setLang(save.lang);
const container = document.getElementById('game')!;
const stage = new Stage(container);
let road = new Road(LEVELS[0].lanes);
let city = new SceneryView(LEVELS[0].scenery, road.width);
stage.setLook(city.look);
road.setLook(city.look.lamps, city.look.ground, city.look.groundY);
const car = new PlayerCar(road);
const traffic = new Traffic(road);
const pickups = new Pickups(road);
stage.scene.add(road.group, city.group, car.group, traffic.group, pickups.group);
const hud = new Hud(container);
const mixer = new Mixer();
mixer.setVolumes(save.musicVolume, save.sfxVolume);
const clock = new AudioClock(mixer.ctx);
const sfx = new Sfx(mixer);
const ui = new UiSound();
ui.setVolume(save.sfxVolume);
stage.shakeOn = save.shake;

type Phase = 'menu' | 'racing' | 'paused' | 'results';
let phase: Phase = 'menu';
let level: LevelDef = LEVELS[0];
let vehicle: Vehicle = vehicleUnlocked(save.lastVehicle) ? vehicleById(save.lastVehicle) : VEHICLES[0];
car.setup(road, vehicle);
let race: Race | null = null;
let music: MusicPlayer | null = null;
let keyCue: Cue | null = null;
/** Partida del modo infinito en curso (null en los niveles). */
let endless: { timeline: EndlessTimeline; music: EndlessMusic; station: number; swapAt: number } | null = null;
/** Segundos de antelación con que se generan las líneas del infinito. */
const ENDLESS_AHEAD = 25;
/** Tiempo aguantado en el infinito, para resultados y récords. */
let survived = '';
let keyChanged = false;
/** Cuenta los arranques: si llega otro mientras se cargan pistas, el viejo no sigue. */
let startToken = 0;
let lines: CueLines | null = null;
let speed: number = WORLD.speedFirstGear;
let distance = 0;
/** Cómo se acerca el tráfico en esta carrera. */
let approach: Approach | null = null;
let invulnerable = 0;
/** Siguiente línea cuyo cambio de capas aún no está programado. */
let layerCue = 0;
/** Pulso del nitro cuyas capas ya están programadas (-1 sin nitro). */
let layerNitro = -1;
let rpm = 0.2;
/** Mensajes ya mostrados en esta carrera (radio y tutorial). */
let shown = new Set<string>();

/** Recuento de lo que pasa en la carrera, para resultados y pruebas. */
const stats = { perfect: 0, good: 0, badShift: 0, missed: 0, crash: 0, pickup: 0 };

const menus = new Menus(container, {
  start: (lvl, veh) => startRace(lvl, veh),
  resume: () => resumeRace(),
  restart: () => startRace(playingId(), vehicle.id),
  quit: () => quitToMenu(),
  settingsChanged: () => {
    mixer.setVolumes(save.musicVolume, save.sfxVolume);
    ui.setVolume(save.sfxVolume);
    stage.shakeOn = save.shake;
    hud.relabel();
    hud.setTrack(trackLabel());
    touchPad.relabel();
  },
  // El coche que se está mirando en la elección, en la carretera de fondo. En carrera no se toca.
  preview: (id) => {
    if (phase !== 'racing' && phase !== 'paused') car.setup(road, vehicleById(id));
  },
  sound: (kind) => ui.play(kind),
  saveRecord: (name) => {
    if (!race) return;
    const entry = {
      name,
      score: race.score,
      // En el infinito no hay nota: se guarda el tiempo aguantado.
      grade: endless ? survived : race.grade(),
      vehicle: vehicle.id,
      date: new Date().toISOString().slice(0, 10),
    };
    addRecord(playingId(), save.difficulty, entry);
    submitScore(playingId(), save.difficulty, entry);
  },
});
const touchPad = new TouchPad(container, (a, at) => raceInput(a, at), () => {
  if (phase === 'racing' && !menus.active) pauseRace();
});
watchTouch();

const gearSpeed = (gear: number): number =>
  WORLD.speedFirstGear + ((WORLD.speedTopGear - WORLD.speedFirstGear) * (gear - 1)) / (vehicle.gears - 1);

/** Lo que se está jugando: un nivel o el modo infinito. */
const playingId = (): number => (endless ? ENDLESS_ID : level.id);

/** Distancia entre grupos de tráfico y probabilidad de parejas, según nivel y vuelta. */
function trafficFor(lvl: LevelDef, lap: number): [number, number] {
  const diff = TRAFFIC.byDifficulty[save.difficulty];
  return [diff.gap * lvl.trafficGap * Math.pow(LAP.trafficGap, lap), Math.min(0.9, diff.pairs * lvl.trafficPairs + LAP.pairs * lap)];
}

const DIFFICULTY_SEED: Record<Difficulty, number> = { easy: 0, normal: 1, hard: 2 };

/** Grupos de coches de unos tramos de música: siempre los mismos para esa semilla y dificultad. */
function writeGroups(spans: TrafficSpan[], lvl: LevelDef, lap: number, seed: number): TrafficGroup[] {
  const [gapScale, pairChance] = trafficFor(lvl, lap);
  return writeTraffic(spans, { lanes: lvl.lanes, gapScale, pairChance, seed: seed * 10 + DIFFICULTY_SEED[save.difficulty] });
}

function songGroups(lvl: LevelDef): TrafficGroup[] {
  const barDur = barDuration(lvl.song);
  let bar = 0;
  const spans = lvl.song.sections.map(([section, bars]): TrafficSpan => {
    const span = { section, start: bar * barDur, bars, barDur };
    bar += bars;
    return span;
  });
  return writeGroups(spans, lvl, 0, lvl.id);
}

const stationGroups = (st: Station): TrafficGroup[] => writeGroups(stationSpans(st), st.level, st.lap, 100 + st.n);

const clockText = (sec: number): string => {
  const s = Math.max(0, sec);
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};

/** Vuelta del dial en el infinito, para el rótulo de la barra de la canción. */
let trackLap = 0;

/** Lo que pone encima de la barra de la canción. */
function trackLabel(): string {
  return endless ? `${t('endless')} · ${t('lapN', { n: trackLap + 1 })}` : `${t('level', { n: level.id })} · ${t(`level${level.id}` as TextKey)}`;
}

/** Cartel del principio de la carrera: nivel, emisora y género. */
function introCard(): void {
  if (endless) {
    hud.intro('Night Shift FM', t('endless'), t('endlessDesc'));
    return;
  }
  hud.intro(t('level', { n: level.id }), t(`level${level.id}` as TextKey), `${STATION_FREQ[level.id - 1]} FM · ${t(`genre${level.id}` as TextKey)} · ${t('bpm', { n: level.song.bpm })}`);
}

function songTime(perfMs: number): number {
  return music ? clock.heardAt(perfMs) - music.startTime : 0;
}

/** Carretera y escenario del nivel (si cambian los carriles o el paisaje). */
function buildWorld(lvl: LevelDef): void {
  // Una carretera o un escenario hechos antes de cargar las piezas de Blender se rehacen.
  if (road.laneCount !== lvl.lanes || !road.complete) {
    stage.scene.remove(road.group);
    road = new Road(lvl.lanes);
    stage.scene.add(road.group);
  }
  if (city.kind !== lvl.scenery || city.group.parent === null || road.width !== lastWidth || !city.complete) {
    stage.scene.remove(city.group);
    city = new SceneryView(lvl.scenery, road.width);
    stage.scene.add(city.group);
  }
  lastWidth = road.width;
  // El neón de los carteles lleva el color de acento del nivel.
  neonMaterial.color.set(lvl.accent).multiplyScalar(2.2);
  stage.setLook(city.look);
  road.setLook(city.look.lamps, city.look.ground, city.look.groundY);
  // Doblados ya: si se pintan antes rectos, cada material se compila dos veces.
  bendObject(stage.scene);
  if (booting) stage.warm();
}
let lastWidth = road.width;

function startRace(levelId: number, vehicleId: VehicleId): void {
  const token = ++startToken;
  mixer.hold = false;
  mixer.resume();
  music?.stop();
  music = null;
  endless = null;
  lines?.dispose();
  lines = null;
  race = null;
  sfx.engineStop(false);
  const veh = vehicleById(vehicleId);
  if (levelId === ENDLESS_ID) {
    startEndless(veh, token);
    return;
  }
  const lvl = LEVELS.find((l) => l.id === levelId) ?? LEVELS[0];
  hud.setVisible(false);
  menus.loading(lvl.id, cancelLoading);
  phase = 'menu';
  const stems = lvl.song.stems
    ? loadStems(mixer.ctx, lvl.song.stems).catch((err) => {
        // Sin pistas (o un navegador que no decodifica Opus): música sintetizada.
        console.warn('Pistas no disponibles, uso la música sintetizada', err);
        return null;
      })
    : Promise.resolve(null);
  Promise.all([stems, loadProps(lvl.scenery).catch((err) => console.warn('Escenario sin cargar', err))]).then(([buffers]) => {
    if (token === startToken) beginRace(lvl, veh, buffers);
  });
}

function startEndless(veh: Vehicle, token: number): void {
  hud.setVisible(false);
  menus.loading(ENDLESS_ID, cancelLoading);
  phase = 'menu';
  // Las canciones enteras de los niveles ocupan mucho: el infinito carga las suyas por trozos.
  dropStems();
  const timeline = new EndlessTimeline(veh.gears);
  const cues = timeline.extend(ENDLESS_AHEAD);
  // El infinito pasa por los cinco escenarios: se cargan todos de entrada.
  const props = loadAllProps().catch((err) => console.warn('Escenarios sin cargar', err));
  Promise.all([
    loadStyle(mixer.ctx, 0).catch((err) => {
      console.warn('Pistas no disponibles: infinito sin música', err);
      return null;
    }),
    props,
  ])
    .then(([buffers]) => {
      if (token !== startToken) return;
      const m = new EndlessMusic(mixer, timeline, buffers);
      endless = { timeline, music: m, station: 0, swapAt: -1 };
      launch(timeline.stations[0].level, veh, new Race(veh, save.difficulty, cues, Infinity), m, null);
    });
}

function beginRace(lvl: LevelDef, veh: Vehicle, buffers: StemBuffers | null): void {
  const r = Race.forSong(lvl.song, veh, save.difficulty);
  const finalAt = lvl.song.finalChorusBar * barDuration(lvl.song);
  const m = buffers ? new StemMusic(mixer, buffers, finalAt) : new Music(mixer, lvl.song);
  // La línea que lleva a la marcha más alta al empezar el estribillo final decide la subida de tono.
  const kc = r.cues.find((c) => c.time >= finalAt - 0.01 && c.targetGear === veh.gears) ?? null;
  launch(lvl, veh, r, m, kc);
}

/** Arranca la carrera ya preparada: mundo, música, líneas, tráfico y HUD. */
function launch(lvl: LevelDef, veh: Vehicle, r: Race, m: MusicPlayer, kc: Cue | null): void {
  level = lvl;
  vehicle = veh;
  buildWorld(level);
  race = r;
  music = m;
  keyCue = kc;
  keyChanged = false;
  music.start(mixer.ctx.currentTime + 0.6);
  music.setLayers(race.activeLayers());
  layerCue = 0;
  layerNitro = -1;
  lines = new CueLines(race.cues, road, vehicle.halfLength);
  stage.scene.add(lines.group);
  bendObject(stage.scene);

  approach = new Approach(r.cues, gearSpeed);
  traffic.reset(road, endless ? stationGroups(endless.timeline.stations[0]) : songGroups(level), approach);
  pickups.reset(road);
  car.setup(road, vehicle);
  car.reset();
  speed = gearSpeed(1);
  invulnerable = 0;
  for (const k of Object.keys(stats) as (keyof typeof stats)[]) stats[k] = 0;
  shown = new Set();

  sfx.engineStart(ENGINES[vehicle.id]);
  hud.setAccent(level.accent);
  hud.clearMessages();
  trackLap = 0;
  hud.setTrack(trackLabel());
  introCard();
  hud.setVisible(true);
  menus.hide();
  phase = 'racing';
}

/** Infinito, en cada fotograma: líneas nuevas, música y cambio de emisora. */
function endlessStep(r: Race, songT: number): void {
  if (!endless) return;
  const fresh = endless.timeline.extend(songT + ENDLESS_AHEAD);
  if (fresh.length) lines?.add(r.append(fresh));
  endless.music.pump(songT);
  const st = endless.timeline.stationAt(songT);
  if (st.n !== endless.station) {
    // Fundido a negro del cambio de emisora; el mundo se cambia cuando la pantalla ya está oscura.
    endless.station = st.n;
    endless.swapAt = songT + 0.15;
    hud.tune();
  }
  if (endless.swapAt >= 0 && songT >= endless.swapAt) {
    endless.swapAt = -1;
    switchStation(r, st);
  }
}

/** Carriles, escenario, tráfico y ventana de la emisora nueva. */
function switchStation(r: Race, st: Station): void {
  const lanesBefore = road.laneCount;
  level = st.level;
  buildWorld(level);
  traffic.reset(road, stationGroups(st), approach);
  pickups.reset(road);
  car.setup(road, vehicle);
  if (road.laneCount !== lanesBefore) car.reset();
  lines?.setRoad(road);
  r.windowScale = Math.pow(LAP.window, st.lap);
  hud.setAccent(level.accent);
  trackLap = st.lap;
  hud.setTrack(trackLabel());
  bendObject(stage.scene);
}

function pauseRace(): void {
  phase = 'paused';
  mixer.hold = true;
  void mixer.ctx.suspend();
  // El HUD se esconde durante la pausa: el cuentarrevoluciones taparía las teclas del menú.
  hud.setVisible(false);
  // Los botones táctiles quedarían encima del menú y se comerían sus toques (pausa sobre
  // «Volver», flechas sobre «Salir al menú»). Al seguir, el fotograma los vuelve a sacar.
  touchPad.setVisible(false);
  menus.pause(pauseInfo());
}

/** Lo que enseña la pausa: dónde estás y cuánto llevas. */
function pauseInfo(): PauseInfo {
  const songT = songTime(performance.now());
  const end = race?.endTime ?? Infinity;
  return {
    level: playingId(),
    vehicle: vehicle.id,
    score: race?.score ?? 0,
    progress: Number.isFinite(end) ? Math.min(1, Math.max(0, songT / end)) : null,
    time: clockText(songT),
  };
}

function resumeRace(): void {
  menus.hide();
  hud.setVisible(true);
  mixer.hold = false;
  mixer.resume();
  phase = 'racing';
}

function quitToMenu(): void {
  music?.stop();
  music = null;
  endless = null;
  lines?.dispose();
  lines = null;
  race = null;
  sfx.engineStop(false);
  mixer.hold = false;
  mixer.resume();
  hud.setVisible(false);
  hud.clearMessages();
  // Saliendo desde la pausa, los coches y premios que había se quedarían quietos delante de la
  // cámara en el fondo del título: fuera del menú no se mueven.
  traffic.reset(road);
  pickups.reset(road);
  phase = 'menu';
  menus.title();
}

/** «Volver» en la pantalla de carga: se olvida la carrera que se estaba preparando. */
function cancelLoading(): void {
  startToken++;
  quitToMenu();
}

function endRace(r: Race, songT: number): void {
  phase = 'results';
  // Las líneas que quedaban se amontonarían sobre el coche parado, y el tráfico lo
  // atravesaría: la carretera se vacía bajo la pantalla de resultados.
  if (lines) lines.group.visible = false;
  traffic.reset(road);
  pickups.reset(road);
  const finished = r.result === 'finished';
  if (finished) {
    music?.stop(0.5);
    sfx.engineStop(false);
  } else {
    music?.stall();
    sfx.engineStop(true);
  }
  hud.setVisible(false);
  hud.clearMessages();
  const hits = stats.perfect + stats.good;
  const fails = stats.badShift + stats.missed;
  const extra = {
    stats: { perfect: stats.perfect, good: stats.good, fails, crashes: stats.crash },
    accuracy: hits + fails > 0 ? hits / (hits + fails) : 0,
    bestStreak: r.bestStreak,
    // Antes de guardar el récord de esta partida, que los resultados guardan al abrirse.
    prevBest: recordsFor(playingId(), save.difficulty)[0]?.score ?? null,
  };
  if (endless) {
    // El infinito solo se acaba calando el motor: no hay nota ni desbloqueos.
    const st = endless.timeline.stationAt(songT);
    survived = clockText(songT);
    menus.results({
      level: ENDLESS_ID,
      vehicle: vehicle.id,
      finished: false,
      score: r.score,
      grade: '',
      ...extra,
      unlocked: [],
      newRecord: qualifies(ENDLESS_ID, save.difficulty, r.score),
      hasNext: false,
      endless: { time: survived, lap: st.lap + 1, where: t(`level${st.style + 1}` as TextKey) },
    });
    return;
  }
  const unlocked: string[] = [];
  if (finished) {
    const u = markPassed(level.id);
    if (u.level) unlocked.push(`${t('level', { n: u.level })}, ${t(`level${u.level}` as TextKey)}`);
    for (const v of u.vehicles) unlocked.push(t(v));
  }
  menus.results({
    level: level.id,
    vehicle: vehicle.id,
    finished,
    score: r.score,
    grade: r.grade(),
    ...extra,
    unlocked,
    newRecord: finished && qualifies(level.id, save.difficulty, r.score),
    hasNext: level.id < LEVELS.length && levelUnlocked(level.id + 1),
  });
}

function handleEvent(ev: RaceEvent): void {
  if (ev.type === 'shift') stats[ev.quality]++;
  else stats[ev.type]++;
  switch (ev.type) {
    case 'shift':
      if (ev.cue === keyCue && music) {
        music.keyChange(keyChangeAt(ev.cue, music));
        keyChanged = true;
      }
      sfx.shift(ev.quality === 'perfect');
      if (ev.raised) sfx.pickup('multiplier');
      // El cambio que cierra un nitro vale el doble, y se dice. En un «bien» se dice también si
      // fue pronto o tarde: así se corrige el tiempo sin adivinar.
      hud.judge(
        (ev.quality === 'perfect' ? t('perfect') : t('good')) + (ev.nitro ? ' ×2' : ''),
        ev.quality,
        ev.quality === 'good' ? (ev.cue.judgedAt < ev.cue.time ? t('early') : t('late')) : '',
      );
      stage.kick(ev.quality === 'perfect' ? 0.3 : 0.15);
      break;
    case 'badShift':
      sfx.grind();
      hud.judge(t('badShift'), 'bad');
      stage.kick(0.3);
      break;
    case 'missed':
      sfx.missed(ev.cue.dir);
      hud.judge(ev.cue.dir === 1 ? t('overRev') : t('lugging'), 'bad');
      stage.kick(0.3);
      break;
    case 'crash':
      sfx.crash();
      hud.judge(t('crash'), 'bad');
      hud.hit();
      stage.kick(1);
      speed *= 1 - WORLD.crashSlowdown;
      invulnerable = WORLD.crashInvulnerable;
      break;
    case 'pickup': {
      sfx.pickup(ev.kind);
      const text =
        ev.kind === 'points'
          ? t('pickPoints', { n: PICKUPS.points * (race?.multiplier ?? 1) })
          : ev.kind === 'nitro'
            ? t('pickNitro')
            : ev.kind === 'repair'
              ? t('pickRepair')
              : `×${race?.multiplier ?? 1}`;
      hud.judge(text, 'perfect');
      if (ev.kind === 'nitro') stage.kick(0.4);
      break;
    }
  }
}

/** Cuentarrevoluciones: sube hacia la zona roja antes de una línea azul y cae antes de una roja. */
function targetRpm(r: Race, songT: number): number {
  const next = r.nextCue();
  if (!next) return 0.55;
  const from = r.lastCueTime();
  const p = Math.min(1, Math.max(0, (songT - from) / Math.max(0.001, next.time - from)));
  const curve = Math.pow(p, 1.8);
  return next.dir === 1 ? 0.3 + 0.7 * curve : 0.8 - 0.68 * curve;
}

/**
 * Las capas siguen las líneas, no las teclas: cada cambio se programa en el reloj de audio
 * para que caiga en el tiempo fuerte de su línea, se acierte o no (una línea fallada también
 * cambia la marcha sola). Esperar a la pulsación lo dejaba 50-150 ms tarde (latencia de
 * salida, un fotograma y el propio jugador): la nota del tiempo fuerte arrancaba y se
 * cortaba, o la capa entraba a media nota, y la canción sonaba a trozos.
 */
const LAYER_AHEAD = 0.3;

function scheduleLayers(r: Race, m: MusicPlayer): void {
  const now = mixer.ctx.currentTime;
  if (r.nitroFrom !== layerNitro) {
    layerNitro = r.nitroFrom;
    if (layerNitro >= 0) {
      // El nitro abre la mezcla en su pulso; lo programado después se anula y se rehace.
      m.setLayers(new Set(LAYERS), Math.max(now, m.startTime + layerNitro));
      while (layerCue > 0 && r.cues[layerCue - 1].time >= layerNitro) layerCue--;
    }
  }
  const horizon = now - m.startTime + LAYER_AHEAD;
  while (layerCue < r.cues.length && r.cues[layerCue].time <= horizon) {
    const c = r.cues[layerCue++];
    // Hasta su línea, el nitro deja sonar todas las capas.
    const nitro = r.nitroFrom >= 0 && c.time >= r.nitroFrom && c.time < r.nitroUntil();
    m.setLayers(nitro ? new Set(LAYERS) : r.layersFor(c.targetGear), Math.max(now, m.startTime + c.time));
  }
}

/**
 * La subida de tono cae en el tiempo fuerte de su línea si aún no ha sonado; si la pulsación
 * llega después, en el compás siguiente, para no partir una nota por la mitad.
 */
function keyChangeAt(cue: Cue, m: MusicPlayer): number {
  const bar = barDuration(level.song);
  const soon = mixer.ctx.currentTime + 0.02;
  let at = m.startTime + cue.time;
  while (at < soon) at += bar;
  return at;
}

/** Primer pulso de la canción desde `songT`: el nitro arranca ahí para que la mezcla entre a tiempo. */
function nextBeat(songT: number): number {
  if (endless) return endless.timeline.nextBeat(songT);
  const beat = barDuration(level.song) / 4;
  return Math.ceil(songT / beat - 1e-9) * beat;
}

/** Recoge un premio. El nitro arranca en el siguiente pulso y dura al menos un compás. */
function collect(r: Race, kind: PickupKind, songT: number): void {
  // El pulso tiene que estar aún por sonar en el reloj de audio, que va por delante de lo que
  // se oye: si no, las capas del nitro se abrirían tarde.
  const unplayed = music ? mixer.ctx.currentTime - music.startTime + 0.02 : songT;
  const beat = nextBeat(Math.max(songT, unplayed));
  r.collect(kind, beat, endless ? endless.timeline.barDurAt(beat) : barDuration(level.song));
}

/** Margen (s) a cada lado de la llegada de un premio en que su carril no puede tener coches. */
const PICKUP_CLEAR = 0.7;

/**
 * ¿Puede salir un premio en este carril? No si un coche pasa por él junto al jugador cuando el
 * premio llega (habría que chocar para cogerlo), ni si hay uno encima del punto de aparición. La
 * llegada se calcula con las marchas de las líneas y con la velocidad de ahora, que con nitro o
 * tras un choque es otra: el carril tiene que estar libre en las dos.
 */
function pickupLaneFree(lane: number, songT: number): boolean {
  const z = -WORLD.spawnDistance;
  if (traffic.snapshot().some((c) => c.lane === lane && Math.abs(c.z - z) < 25)) return false;
  if (!approach) return true;
  const scripted = approach.reach(songT, WORLD.spawnDistance);
  const current = songT + WORLD.spawnDistance / Math.max(1, speed);
  return !traffic.busy(lane, Math.min(scripted, current) - PICKUP_CLEAR, Math.max(scripted, current) + PICKUP_CLEAR);
}

/** Radio de Vela y, en el nivel 1 mientras no esté pasado, los textos del tutorial. */
function messages(r: Race, songT: number): void {
  const once = (key: string, at: number, show: () => void) => {
    if (songT >= at && !shown.has(key)) {
      shown.add(key);
      show();
    }
  };
  if (endless) {
    // Vela presenta cada emisora; al volver a la primera, avisa de la vuelta nueva.
    const st = endless.timeline.stationAt(songT);
    const text = st.n === 0 ? t('endlessIntro') : st.style === 0 ? t('lapUp', { n: st.lap + 1 }) : t(`station${st.style + 1}` as TextKey);
    once(`station${st.n}`, st.sweepStart + 0.3, () => hud.radio(text));
    return;
  }
  once('radio', 0.8, () => hud.radio(t(`radio${level.id}` as TextKey)));
  // El mensaje de un oyente llega en el break de la canción.
  once('listener', barDuration(level.song) * level.song.breakBar, () => hud.radio(t(`listener${level.id}` as TextKey)));
  if (level.id !== 1 || save.passed.includes(1)) return;
  const firstUp = r.cues.find((c) => c.dir === 1);
  const firstDown = r.cues.find((c) => c.dir === -1);
  // Con el dedo o con mando, los textos hablan de sus botones en vez de las teclas.
  const tp = usingTouch() ? 'Touch' : usingPad() ? 'Pad' : '';
  if (firstUp) once('tutUp', firstUp.time - 3.5, () => hud.hint(t(`tutUp${tp}` as TextKey), 4));
  once('tutLane', 9, () => hud.hint(t(`tutLane${tp}` as TextKey), 3.5));
  if (firstDown) once('tutDown', firstDown.time - 3.5, () => hud.hint(t(`tutDown${tp}` as TextKey), 4));
  once('tutPickup', 24, () => hud.hint(t('tutPickup'), 4));
}

window.addEventListener('keydown', (e) => {
  if (menus.active) {
    mixer.resume();
    if (menus.key(e)) e.preventDefault();
    return;
  }
  if (phase !== 'racing' || !race || e.repeat) return;
  switch (e.code) {
    case 'ShiftRight':
    case 'ArrowUp':
    case 'KeyW':
      raceInput('up', e.timeStamp);
      break;
    case 'ShiftLeft':
    case 'ArrowDown':
    case 'KeyS':
      raceInput('down', e.timeStamp);
      break;
    case 'ArrowLeft':
    case 'KeyA':
      raceInput('left', e.timeStamp);
      break;
    case 'ArrowRight':
    case 'KeyD':
      raceInput('right', e.timeStamp);
      break;
    case 'Escape':
    case 'KeyP':
      pauseRace();
      break;
    case 'KeyR':
      startRace(playingId(), vehicle.id);
      break;
    default:
      return;
  }
  e.preventDefault();
});
window.addEventListener('pointerdown', () => mixer.resume());
// En el móvil el audio solo se desbloquea al levantar el dedo (al tocar no cuenta como gesto).
window.addEventListener('pointerup', () => mixer.resume());
window.addEventListener('touchend', () => mixer.resume());
// Girar el móvil a vertical en plena carrera la pausa: en vertical solo se ve el aviso de girarlo.
matchMedia('(orientation: portrait)').addEventListener('change', (e) => {
  if (e.matches && usingTouch() && phase === 'racing' && !menus.active) pauseRace();
});
// Al cambiar de pestaña el audio se para (Mixer); sin pausa, al volver la carrera seguía de golpe
// en mitad de una frase. Ahora espera en el menú de pausa.
document.addEventListener('visibilitychange', () => {
  if (document.hidden && phase === 'racing' && !menus.active) pauseRace();
});

/** Marchas y carril, con teclado, mando o pantalla. `at`: cuándo se pulsó (escala de performance.now()). */
function raceInput(a: PadAction, at: number): void {
  if (phase !== 'racing' || !race) return;
  if (a === 'up' || a === 'down') race.shift(a === 'up' ? 1 : -1, songTime(at));
  else car.steer(a === 'left' ? -1 : 1);
}
// El mando llega como teclas: en carrera los gatillos cambian de marcha y Start pausa.
startGamepad(() => (phase === 'paused' ? 'pause' : phase === 'racing' && !menus.active ? 'race' : 'menu'));

let lastFrame = performance.now();
let bendClock = 0;
/** Mientras el logo del estudio tapa la pantalla, la escena no se pinta: solo se compila. */
let booting = true;

function frame(now: number): void {
  const elapsed = Math.max(0, (now - lastFrame) / 1000);
  const dt = Math.min(0.05, elapsed);
  lastFrame = now;
  clock.sample();
  const songT = songTime(now);

  let targetSpeed = 30;
  let nextDir: 0 | 1 | -1 = 0;
  let nextGear = 1;
  let nextNear = 0;
  let nitro = 0;

  if (phase === 'paused') {
    if (!booting) stage.render();
    requestAnimationFrame(frame);
    return;
  }

  if (race && (phase === 'racing' || phase === 'results')) {
    if (phase === 'racing') {
      endlessStep(race, songT);
      race.update(songT);
      invulnerable = Math.max(0, invulnerable - dt);
      if (traffic.update(songT, dt, speed, car.x, invulnerable <= 0, vehicle)) race.crash();
      for (const kind of pickups.update(dt, speed, car.x, race.engine, (lane) => pickupLaneFree(lane, songT))) collect(race, kind, songT);
      for (const ev of race.drainEvents()) handleEvent(ev);
      const nitroOn = race.nitroActive(songT);
      if (music) scheduleLayers(race, music);
      nitro = race.nitroLeft(songT);
      rpm += (targetRpm(race, songT) + (nitroOn ? 0.1 : 0) - rpm) * Math.min(1, dt * 12);
      sfx.engineSet(rpm);
      // Los mensajes solo gastan su tiempo en carrera: tras una pausa siguen donde estaban. Con el
      // tiempo real (no el `dt` recortado), para que un móvil lento no los deje el doble.
      hud.tick(Math.min(0.25, elapsed));
      messages(race, songT);
      if (race.result !== 'running') endRace(race, songT);
    } else {
      rpm += ((race.result === 'stalled' ? 0 : 0.3) - rpm) * Math.min(1, dt * 3);
    }
    targetSpeed = race.result === 'stalled' ? 0 : gearSpeed(race.gear) * (race.nitroActive(songT) ? PICKUPS.nitroBoost : 1);
    const next = race.nextCue();
    if (next) {
      nextDir = next.dir;
      nextGear = next.targetGear;
      const bar = endless ? endless.timeline.barDurAt(songT) : barDuration(level.song);
      nextNear = Math.min(1, Math.max(0, 1 - (next.time - songT) / (2 * bar)));
    }
    lines?.update(songT, speed);
  }

  // Curvas en los breaks y en el puente: una vez a la izquierda, la siguiente a la derecha.
  let curveTarget = 0;
  if (race && phase === 'racing' && endless) {
    const section = endless.timeline.sectionAt(songT);
    if (section === 'break' || section === 'bridge') curveTarget = (endless.station % 2 ? 1 : -1) * 0.0008;
  } else if (race && phase === 'racing') {
    const { section, index } = sectionAt(level.song, Math.floor(songT / barDuration(level.song)));
    if (section === 'break' || section === 'bridge') curveTarget = (index % 2 ? 1 : -1) * 0.0008;
  }
  curve.value += (curveTarget - curve.value) * Math.min(1, dt * 0.5);
  bendClock -= dt;
  if (bendClock <= 0) {
    // Los materiales nuevos (líneas, coches que acaban de cargar) se preparan para doblarse.
    bendObject(stage.scene);
    if (booting) stage.warm();
    bendClock = 1;
  }

  speed += (targetSpeed - speed) * Math.min(1, dt * WORLD.speedResponse);
  distance += speed * dt;
  road.update(distance);
  city.update(speed * dt);
  car.update(dt, speed * dt);
  const speed01 = Math.max(0, (speed - WORLD.speedFirstGear) / (WORLD.speedTopGear - WORLD.speedFirstGear));
  stage.follow(car.x, speed01, dt);
  hud.update({
    score: race?.score ?? 0,
    engine: race?.engine ?? 100,
    gear: race?.gear ?? 1,
    kmh: Math.round(speed * 2.4),
    rpm,
    nextDir,
    nextGear,
    nextNear,
    multiplier: race?.multiplier ?? 1,
    streak: race?.streak ?? 0,
    nitro,
    progress: race && Number.isFinite(race.endTime) ? Math.min(1, Math.max(0, songT / race.endTime)) : null,
    clock: race ? (endless ? clockText(songT) : `${clockText(songT)} / ${clockText(race.endTime)}`) : '',
  });
  touchPad.setVisible(phase === 'racing' && !menus.active);
  if (!booting) stage.render();
  requestAnimationFrame(frame);
}

function endlessDebug(tl: EndlessTimeline, songT: number) {
  const st = tl.stationAt(songT);
  return { station: st.n, style: st.style, lap: st.lap, sweepStart: st.sweepStart, windowMs: Math.round((race?.window() ?? 0) * 1000), section: tl.sectionAt(songT) };
}

// Solo en desarrollo: estado legible desde fuera para jugar partidas con un bot.
if (import.meta.env.DEV) {
  Object.assign(window, {
    __stretto: {
      start: (lvl: number, veh: VehicleId) => startRace(lvl, veh),
      nitro: () => race && collect(race, 'nitro', songTime(performance.now())),
      curve,
      state: () => ({
        phase,
        level: level.id,
        vehicle: vehicle.id,
        songT: songTime(performance.now()),
        speed,
        gear: race?.gear ?? 1,
        engine: race?.engine ?? 100,
        score: race?.score ?? 0,
        multiplier: race?.multiplier ?? 1,
        nitroFrom: race?.nitroFrom ?? -1,
        result: race?.result ?? 'running',
        grade: race && race.result === 'finished' ? race.grade() : null,
        next: race?.nextCue() ? { time: race.nextCue()!.time, dir: race.nextCue()!.dir } : null,
        cues: race?.cues.length ?? 0,
        lane: car.lane,
        laneCount: road.laneCount,
        traffic: traffic.snapshot(),
        stats: { ...stats },
        keyChanged,
        stems: music instanceof StemMusic,
        endless: endless ? endlessDebug(endless.timeline, songTime(performance.now())) : null,
      }),
    },
  });
}

hud.setVisible(false);
menus.title();
// El logo del estudio tapa el título hasta que acaba o se salta. Antes, un fotograma con lo que
// ya hay (compila el bloom y la escena inicial) mientras la pantalla aún está vacía; durante el
// logo no se pinta nada más, para que no se quede a tirones.
bendObject(stage.scene);
stage.render();
void playBoot(mixer).then(() => {
  booting = false;
  // Récords que no se pudieron subir al ranking online la última vez.
  void flushScores();
});
requestAnimationFrame(frame);
// El fondo del título se rehace con las piezas de Blender en cuanto llegan.
void loadProps(level.scenery)
  .then(() => {
    if (phase === 'menu') buildWorld(level);
  })
  .catch((err) => console.warn('Escenario sin cargar', err));
// Las pistas del último nivel jugado se van descargando mientras el jugador está en el menú.
// Solo ese: cada canción decodificada ocupa unos 340 MB.
const preload = LEVELS.find((l) => l.id === save.lastLevel);
if (preload?.song.stems && levelUnlocked(preload.id)) void loadStems(mixer.ctx, preload.song.stems).catch(() => undefined);
