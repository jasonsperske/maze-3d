import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { useXR, useXRInputSourceState, XROrigin } from "@react-three/xr";
import * as THREE from "three";
import { drawCell, drawFigure, drawMarks } from "../render/honeycombGeometry";
import { makeHoneycombMaterial, torchUniforms } from "../render/honeycombMaterial";
import { type LevelConfig } from "../types/LevelConfig";
import { BLUR, Twitch } from "../utils/twitch";
import { offerDoor, withdrawDoor } from "../utils/doorPrompt";
import { FACES, STANDING, Walker, type Honeycomb, type HoneycombDoor } from "../utils/honeycomb";
import { column, invert, mul, reach, shift, turn, untwist, type M4 } from "../utils/lorentz";
import { Pursuit, apart, between, inTorch } from "../utils/pursuit";
import { play } from "../render/sounds";
import { makeSeededRandom } from "../utils/seededRandom";
import { ScreenFade } from "./ScreenFade";

const EYE = 1.65;
const SPEED = 4;
const XR_SPEED = 2.4;
const XR_TURN = 2;
const LONGEST_STEP = 0.1;
/** Seconds or so for somebody's sense of down to catch up with their feet. */
const LEAN = 0.16;
const MOUSE = 0.002;
/** How far away a cube can be before there's nothing of it left to see, and how far its corners are from its middle. */
const FAR = 5.4;
const CORNER = 1.3;
/** And how near a door is before anybody could make out what's on it. */
const READABLE = 2.6;
const NOWHERE = { color: "#0a0908", density: 0.03 };

const deadZone = (v: number) => (Math.abs(v) < 0.15 ? 0 : (Math.sign(v) * (Math.abs(v) - 0.15)) / 0.85);

/** Let go of some of a lean. */
function straighten(lean: M4, delta: number, over: number): M4 {
  const { axis, angle } = untwist(lean);
  const left = angle * Math.exp(-delta / over);
  return turn(axis, left < 0.002 ? 0 : left);
}

interface Figure {
  walker: Walker;
  speed: number;
  stride: number;
  /** Seconds until they think of something else to do, and whether it's nothing. */
  until: number;
  still: boolean;
  veer: number;
  /** Seconds they will go on being angry for, and until they do anything about it. */
  anger: number;
  pause: number;
  detour: number;
  parts: Array<{ mesh: THREE.Mesh; from: number; swing: number; head?: boolean }>;
}

/** Somebody being carried off, and by whom. */
interface Carried {
  by: Figure;
  to: Walker;
  time: number;
  /** When they started to be put down. */
  down: number;
  twitch: Twitch;
  /** Where they were looking from when they were picked up, as seen from where they will be. */
  from: { way: [number, number, number]; axis: [number, number, number]; angle: number };
  /** In a headset: which way they were facing in the room, and how much taller they'd need to be. */
  room: { yaw: number; short: number };
  /** Looking about, since. */
  yaw: number;
}

/** Seconds somebody looks at whoever lit them up, before they come. */
const STARE = 1.1;
const CATCH = 0.95;
/** Held up at arm's length, a little off the ground. Metres, metres a second, and how fast they turn with somebody in their arms. */
const HOLD = { ahead: 0.62, lift: 0.12, speed: 3.6, turning: 2.6 };
/** Seconds to be picked up in, to be put down in, and that anybody is carried for at most. */
const CARRY = { up: 0.5, down: 0.45, most: 11 };
/** What's left of anybody's speed in a headset. */
const EASY = 0.6;
/** How far up their arms come. */
const REACH = 1.35;

/** Three keeps its hands off: these aren't matrices it would know what to do with. */
function placed(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry, material);
  mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = mesh.frustumCulled = false;
  mesh.raycast = () => {};
  return mesh;
}

interface HyperbolicWorldProps {
  comb: Honeycomb;
  player: Walker;
  pitch: RefObject<number>;
  seed: number;
  config: LevelConfig;
  marks: { counts: Record<string, number>; origins: Record<string, string> };
  torch: number;
  onDoor: (door: HoneycombDoor) => void;
  onCaught: () => void;
}

/** The level, everybody in it, and the person looking at it. The camera never moves. */
export function HyperbolicWorld({ comb, player, pitch, seed, config, marks, torch, onDoor, onCaught }: HyperbolicWorldProps) {
  const { camera } = useThree();
  const m = comb.scale;
  const fog = config.fog ?? NOWHERE;

  const { cells, material } = useMemo(() => {
    const material = makeHoneycombMaterial(m, fog);
    return { material, cells: comb.cells.map((_, c) => placed(drawCell(comb, c), material)) };
  }, [comb, m, fog]);
  useEffect(() => () => {
    cells.forEach((mesh) => mesh.geometry.dispose());
    material.dispose();
  }, [cells, material]);

  // Written out as they come near: a door nobody can read doesn't need it yet
  const board = useRef<THREE.Group>(null);
  const chalk = useMemo(() => {
    const marked = comb.doors.filter((door) => marks.counts[door.id]);
    return { waiting: new Set(marked), drawn: [] as Array<{ cell: number; mesh: THREE.Mesh; texture: THREE.Texture }> };
  }, [comb, marks]);
  useEffect(() => () => {
    for (const { mesh, texture } of chalk.drawn) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
      (mesh.material as THREE.Material).dispose();
      texture.dispose();
    }
    chalk.drawn.length = 0;
    comb.doors.forEach((door) => marks.counts[door.id] && chalk.waiting.add(door));
  }, [chalk, comb, marks, fog]);
  const write = (door: HoneycombDoor) => {
    chalk.waiting.delete(door);
    const { geometry, texture } = drawMarks(door.face, m, marks.counts[door.id], marks.origins[door.id], seed ^ (door.cell * 73856093) ^ door.face);
    const mesh = placed(geometry, makeHoneycombMaterial(m, fog, texture));
    board.current?.add(mesh);
    chalk.drawn.push({ cell: door.cell, mesh, texture });
  };

  const figures = useMemo((): Figure[] => {
    const random = makeSeededRandom(seed ^ 0xf165);
    const shape = drawFigure(m);
    const floors = comb.cells.flatMap((cell, c) =>
      cell.away > 1 ? [] : FACES.filter((f) => cell.solid[f] && !cell.door[f] && cell.stairs[f].some(Boolean) && !(c === comb.start.cell && f === comb.start.face)).map((face) => ({ cell: c, face })));
    return Array.from({ length: Math.min(floors.length, config.hyperbolic?.figures ?? 0) }, () => {
      const [floor] = floors.splice(Math.floor(random() * floors.length), 1);
      const walker = new Walker(comb, { ...floor, at: STANDING[floor.face] });
      walker.turn(random() * Math.PI * 2);
      return {
        walker, speed: 0.55 + random() * 0.4, stride: random() * 6, until: random() * 6, still: random() < 0.4, veer: 0, anger: 0, pause: 0, detour: 0,
        parts: [{ geometry: shape.body, from: 0, swing: 0 }, { ...shape.head, swing: 0, head: true }, ...shape.limbs]
          .map(({ geometry, ...rest }) => ({ mesh: placed(geometry, material), ...rest })),
      };
    });
  }, [comb, config, m, material, seed]);
  useEffect(() => () => figures.forEach(({ parts }) => parts.forEach(({ mesh }) => mesh.geometry.dispose())), [figures]);

  const provoked = config.sinister?.provoked;
  const pursuit = useMemo(() => (provoked ? new Pursuit(comb) : null), [comb, provoked]);
  const carried = useRef<Carried | null>(null);
  /** Everywhere else a head has been since the last picture. */
  const ghosts = useMemo(() => (provoked ? BLUR : []).map((alpha, i) => {
    const mesh = placed(new THREE.BufferGeometry(), makeHoneycombMaterial(m, fog, undefined, alpha));
    mesh.visible = false;
    mesh.renderOrder = BLUR.length - i;
    return mesh;
  }), [provoked, m, fog]);
  useEffect(() => () => ghosts.forEach((mesh) => (mesh.material as THREE.Material).dispose()), [ghosts]);
  useEffect(() => () => {
    carried.current = null;
  }, [comb]);

  useEffect(() => {
    torchUniforms.uTorch.value = torch;
  }, [torch]);

  // --- On a screen -----------------------------------------------------------
  const keys = useRef(new Set<string>());
  const level = useRef(false);
  const session = useXR((xr) => xr.session);
  const inHeadset = useRef(false);
  inHeadset.current = session != null;
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.altKey) keys.current.add(e.code);
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.code);
    const drop = () => keys.current.clear();
    const move = (e: MouseEvent) => {
      if (document.pointerLockElement !== document.body || inHeadset.current) return;
      level.current = false;
      if (carried.current) carried.current.yaw -= e.movementX * MOUSE;
      else player.turn(-e.movementX * MOUSE);
      pitch.current = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch.current - e.movementY * MOUSE));
    };
    const lock = () => {
      level.current = document.pointerLockElement !== document.body;
    };
    const click = () => {
      if (!inHeadset.current && !document.pointerLockElement) document.body.requestPointerLock();
    };
    document.addEventListener("keydown", down);
    document.addEventListener("keyup", up);
    window.addEventListener("blur", drop);
    document.addEventListener("mousemove", move);
    document.addEventListener("pointerlockchange", lock);
    document.addEventListener("click", click);
    return () => {
      document.removeEventListener("keydown", down);
      document.removeEventListener("keyup", up);
      window.removeEventListener("blur", drop);
      document.removeEventListener("mousemove", move);
      document.removeEventListener("pointerlockchange", lock);
      document.removeEventListener("click", click);
    };
  }, [player, pitch]);

  // --- In a headset ----------------------------------------------------------
  const origin = useRef<THREE.Group>(null);
  const left = useXRInputSourceState("controller", "left");
  const right = useXRInputSourceState("controller", "right");
  const lastHead = useRef<[number, number] | null>(null);
  const fade = useRef(0);
  const changes = useRef(0);
  const look = useRef(new THREE.Vector3());

  /** Where somebody being carried would have their feet: facing whoever has them. */
  const grip = ({ by, time, down, yaw, room }: Carried): M4 => {
    const lift = HOLD.lift * (1 - THREE.MathUtils.smoothstep(time, down, down + CARRY.down)) + room.short;
    return mul(mul(by.walker.body(), shift(0, lift / m, 0)), mul(shift(0, 0, -HOLD.ahead / m), turn([0, 1, 0], Math.PI - room.yaw + yaw)));
  };
  /** What is left of the way from where they were to there. */
  const pickedUp = ({ time, from: { way: [x, y, z], axis, angle } }: Carried): M4 => {
    const left = 1 - THREE.MathUtils.smoothstep(time, 0, CARRY.up);
    return mul(shift(x * left, y * left, z * left), turn(axis, angle * left));
  };

  /** Moves the player about, and returns the frame everything is drawn from. */
  const onScreen = (delta: number): M4 => {
    const k = keys.current;
    const pressed = (...codes: string[]) => (codes.some((c) => k.has(c)) ? 1 : 0);
    const yaw = pressed("ArrowLeft") - pressed("ArrowRight");
    const held = carried.current;
    if (yaw && held) held.yaw += yaw * 2 * delta;
    else if (yaw) player.turn(yaw * 2 * delta);
    if (level.current) pitch.current *= Math.exp(-delta * 4);
    const x = pressed("KeyD") - pressed("KeyA");
    const z = pressed("KeyS", "ArrowDown") - pressed("KeyW", "ArrowUp");
    const speed = (SPEED * delta) / (Math.hypot(x, z) || 1);
    if (!held && (x || z)) player.move(x * speed, z * speed);
    player.lean = straighten(player.lean, delta, LEAN);
    camera.position.set(0, 0, 0);
    camera.quaternion.identity();
    look.current.set(0, Math.sin(pitch.current), -Math.cos(pitch.current));
    torchUniforms.uTorchFrom.value.set(0.22, -0.24, 0);
    torchUniforms.uTorchTo.value.set(-0.03, 0.035, -1).normalize();
    return mul(mul(held ? grip(held) : player.body(), shift(0, EYE / m, 0)), mul(turn([1, 0, 0], pitch.current), held ? pickedUp(held) : turn([0, 1, 0], 0)));
  };

  const inside = (delta: number): M4 => {
    const e = camera.matrix.elements;
    const [hx, hz] = [e[12], e[14]];
    look.current.set(-e[8], -e[9], -e[10]);
    const flat = Math.hypot(e[8], e[10]) > 1e-3 ? [-e[8], -e[10]] : [e[4], e[6]];
    const d = Math.hypot(flat[0], flat[1]) || 1;
    const [fx, fz] = [flat[0] / d, flat[1] / d];
    const last = lastHead.current;
    // Turning in the chair, walking about the room, and the stick, all in the rig's terms
    const held = carried.current;
    if (last && !held) player.move(hx - last[0], hz - last[1]);
    lastHead.current = [hx, hz];
    const ahead = -deadZone(left?.gamepad["xr-standard-thumbstick"]?.yAxis ?? 0);
    const aside = deadZone(left?.gamepad["xr-standard-thumbstick"]?.xAxis ?? 0);
    const speed = (XR_SPEED * delta) / Math.max(1, Math.hypot(ahead, aside));
    if (!held && (ahead || aside)) player.move((fx * ahead - fz * aside) * speed, (fz * ahead + fx * aside) * speed);
    const yaw = deadZone(right?.gamepad["xr-standard-thumbstick"]?.xAxis ?? 0);
    if (yaw && held) held.yaw -= yaw * XR_TURN * delta;
    else if (yaw) player.turn(-yaw * XR_TURN * delta);
    // Nobody should have the world swung round them in one of these. Blink, and it's done.
    // Except by somebody who has hold of them, and who stays where they are while it goes round.
    if (player.changes !== changes.current && !(held && held.time > 0)) fade.current = 1;
    player.lean = turn([0, 1, 0], 0);
    fade.current = Math.max(0, fade.current - delta / 0.45);
    // Their head stays over the middle, however far across the room they've gone
    origin.current?.position.set(-hx, 0, -hz);
    origin.current?.updateMatrixWorld();
    return held ? grip(held) : player.body();
  };

  const life = (figure: Figure, delta: number) => {
    const { walker } = figure;
    figure.until -= delta;
    if (figure.until < 0) {
      figure.still = !figure.still && Math.random() < 0.3;
      figure.until = figure.still ? 2 + Math.random() * 7 : 3 + Math.random() * 9;
      figure.veer = (Math.random() - 0.5) * 0.5;
    }
    if (!figure.still) {
      figure.stride += delta * figure.speed * 4.2;
      if (figure.veer) walker.turn(figure.veer * delta);
      if (!walker.move(0, -figure.speed * delta)) {
        // Up against something. Turn away from it, always the same way until they're clear.
        walker.turn(delta * 2.2);
        figure.veer = 0;
      }
    }
    walker.lean = straighten(walker.lean, delta, 0.3);
  };

  /** Anybody the light has touched. */
  const hunt = (figure: Figure, delta: number, presenting: boolean) => {
    const { walker } = figure;
    figure.anger -= delta;
    figure.pause -= delta;
    walker.lean = straighten(walker.lean, delta, 0.3);
    figure.still = figure.pause > 0;
    const speed = figure.still ? 0 : (provoked!.speed ?? 3.1) * (presenting ? EASY : 1);
    figure.stride += delta * speed * 3;
    if (!pursuit!.advance(walker, player, speed, delta, figure)) figure.anger = 0;
  };

  const pickUp = (by: Figure, body: M4, presenting: boolean) => {
    const e = camera.matrix.elements;
    const held: Carried = {
      by, to: new Walker(comb, pursuit!.within(player, 3, 5)), time: 0, down: Infinity, twitch: new Twitch(), yaw: 0,
      from: { way: [0, 0, 0], axis: [0, 1, 0], angle: 0 },
      room: presenting ? { yaw: Math.atan2(e[8], e[10]), short: EYE - e[13] } : { yaw: 0, short: 0 },
    };
    if (!presenting) {
      // `body` is where they are from where the player is looking, so this is the other way about
      pitch.current = 0;
      const eye = mul(invert(mul(grip(held), shift(0, EYE / m, 0))), mul(by.walker.body(), invert(body)));
      const way = reach(column(eye, 3));
      held.from = { way, ...untwist(mul(shift(-way[0], -way[1], -way[2]), eye)) };
    } else fade.current = 1;
    figures.forEach((f) => (f.anger = 0));
    by.detour = 0;
    carried.current = held;
    play("caught");
    onCaught();
  };

  /** Takes them wherever it is they're being taken. */
  const carry = (held: Carried, delta: number, presenting: boolean) => {
    const { by: { walker }, by, to } = held;
    held.time += delta;
    if (held.twitch.update(delta) && Math.random() < 0.5) play("twitch");
    walker.lean = straighten(walker.lean, delta, 0.3);
    by.still = held.time < CARRY.up || held.time >= held.down;
    const speed = by.still ? 0 : HOLD.speed * (presenting ? EASY : 1);
    by.stride += delta * speed * 2.4;
    if (held.time < held.down) {
      const going = pursuit!.advance(walker, to, speed, delta, by, HOLD.turning);
      const there = walker.cell === to.cell && walker.face === to.face && between(walker.at, to.at, m) < 0.5;
      if (!going || there || held.time > CARRY.most) held.down = held.time;
    }
    player.put(walker);
    if (held.time < held.down + CARRY.down) return;
    // Put down facing them, and they've forgotten what it was about
    player.turn(Math.PI - held.room.yaw + held.yaw);
    const [sin, cos] = [Math.sin(held.yaw - held.room.yaw), Math.cos(held.yaw - held.room.yaw)];
    player.move(-sin * HOLD.ahead, cos * HOLD.ahead);
    changes.current = player.changes;
    by.still = true;
    by.until = 2.5;
    carried.current = null;
  };

  useFrame((_, elapsed, frame) => {
    const delta = Math.min(elapsed, LONGEST_STEP);
    const presenting = session != null;
    if (presenting && !frame) return;
    if (!presenting) {
      lastHead.current = null;
      fade.current = 0;
    }
    if (carried.current) carry(carried.current, delta, presenting);
    const eye = presenting ? inside(delta) : onScreen(delta);
    changes.current = player.changes;

    const view = invert(mul(comb.cells[player.cell].frame, eye));
    const frames = comb.cells.map((cell) => mul(view, cell.frame));
    cells.forEach((mesh, c) => {
      const f = frames[c];
      // Too far to see, or on the desktop, behind them
      mesh.visible = f[15] < Math.cosh(FAR) && (presenting || Math.asinh(f[14]) < CORNER);
      mesh.matrixWorld.fromArray(f);
    });
    // One a frame, so that nobody notices
    for (const door of chalk.waiting) {
      if (frames[door.cell][15] > Math.cosh(READABLE)) continue;
      write(door);
      break;
    }
    for (const { cell, mesh } of chalk.drawn) {
      mesh.visible = cells[cell].visible;
      mesh.matrixWorld.fromArray(frames[cell]);
    }
    for (const ghost of ghosts) ghost.visible = false;
    for (const figure of figures) {
      const { walker, parts } = figure;
      const held = carried.current?.by === figure ? carried.current : null;
      if (!held && pursuit && figure.anger > 0) hunt(figure, delta, presenting);
      else if (!held) life(figure, delta);
      const { stride, still } = figure;
      const body = mul(frames[walker.cell], walker.body());
      if (pursuit && !carried.current) {
        const { uTorchFrom: { value: from }, uTorchTo: { value: to } } = torchUniforms;
        if (torch > 0 && inTorch(body, m, from, to) && pursuit.sees(player, walker)) {
          if (figure.anger <= 0) {
            figure.pause = STARE;
            play("scrape");
          }
          figure.anger = provoked!.memory ?? 25;
        }
        if (figure.anger > 0 && figure.pause <= 0 && apart(body, m, presenting ? null : EYE) < CATCH && pursuit.sees(player, walker)) {
          pickUp(figure, body, presenting);
        }
      }
      const reaching = figure.anger > 0 || carried.current?.by === figure;
      for (const { mesh, from, swing, head } of parts) {
        mesh.visible = body[15] < Math.cosh(FAR);
        // Arms hang from higher up than legs
        const angle = head ? 0 : reaching && from > 1 ? REACH : still ? 0 : Math.sin(stride) * 0.42 * swing;
        if (head && held) {
          const thrown = ([shake, nod, tilt]: [number, number, number]) =>
            mul(body, mul(mul(shift(0, from / m, 0), mul(turn([0, 1, 0], shake), mul(turn([1, 0, 0], nod), turn([0, 0, 1], tilt)))), shift(0, -from / m, 0)));
          mesh.matrixWorld.fromArray(thrown(held.twitch.at));
          held.twitch.blur(ghosts.length).forEach((pose, i) => {
            ghosts[i].geometry = mesh.geometry;
            ghosts[i].visible = true;
            ghosts[i].matrixWorld.fromArray(thrown(pose));
          });
          continue;
        }
        mesh.matrixWorld.fromArray(angle ? mul(body, mul(mul(shift(0, from / m, 0), turn([1, 0, 0], angle)), shift(0, -from / m, 0))) : body);
      }
    }

    const door = !carried.current && player.door([look.current.x, look.current.y, look.current.z]);
    if (door) offerDoor(door, () => onDoor(door));
    else withdrawDoor();
  });

  return (
    <>
      <XROrigin ref={origin} />
      {cells.map((mesh, i) => <primitive key={i} object={mesh} dispose={null} />)}
      {figures.flatMap(({ parts }, i) => parts.map(({ mesh }, k) => <primitive key={`${i}-${k}`} object={mesh} dispose={null} />))}
      {ghosts.map((mesh, i) => <primitive key={`ghost-${i}`} object={mesh} dispose={null} />)}
      <group ref={board} />
      <ScreenFade amount={fade} />
    </>
  );
}
