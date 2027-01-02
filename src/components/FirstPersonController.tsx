import { useRef, useEffect } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Vector3, Euler, Quaternion, Raycaster, Vector2, type Group } from "three";
import { XROrigin, useXR, useXRInputSourceState } from "@react-three/xr";
import { type MazeCell } from "../utils/mazeGenerator";
import { type Pillar } from "../utils/openPlan";
import { clearOfLedges, hitsArch, hitsLedge, type DoorPlacement, type MazeLayout } from "../render/mazeLayout";
import { hitsPartition } from "../utils/restless";
import { keepInTunnel } from "../utils/tunnels";
import { slideAt, slideFrom, slideNear, type Slide } from "../utils/slides";
import { WATER_DROP } from "../utils/pools";
import { EYE_HEIGHT, type StackRuntime } from "../render/stackLayout";
import { standing, stepFeet, wrapHeight } from "../utils/fall";
import { ScreenFade } from "./ScreenFade";
import { offerDoor, withdrawDoor } from "../utils/doorPrompt";

interface FirstPersonControllerProps {
  maze: MazeCell[][];
  cellSize: number;
  pillars?: Pillar[];
  doors: DoorPlacement[];
  /** Multi-storey levels: takes over collision, and puts ground under the player. */
  stack?: StackRuntime;
  layout: MazeLayout;
  position: Vector3;
  initialRotation?: Euler;
  onPositionChange: (position: Vector3) => void;
  onRotationChange?: (rotation: Euler) => void;
  onDoorCollision?: (doorPosition: { x: number; y: number; z: number }, wallNormalAngle: number, id?: string) => void;
}

// Locomotion is deliberately slower in VR than the desktop's 5 m/s: sliding a
// headset through 4m cells at running speed is a reliable way to make someone
// sick.
const XR_MOVE_SPEED = 3;
const XR_TURN_SPEED = 2.0; // radians per second, smooth turn
const THUMBSTICK_DEAD_ZONE = 0.15;
const THUMBSTICK = "xr-standard-thumbstick";
// How long a fall lasts before it goes dark and you wake up somewhere else.
// Falling is a sight worth having on a screen and a horrible one in a headset.
const FALL = { after: 3.2, over: 1.3 };
const XR_FALL = { after: 0.15, over: 0.35 };
const GRAVITY = 9.8;
// How far a door can be opened from, and how far to either side of its middle
const DOOR_REACH = 1.7;
const DOOR_WIDTH = 1.1;
const BODY = 0.3; // how close the player can get to a wall
const SHOVE_SPEED = 3; // m/s, away from the face of a ledge just stepped off
// Down a waterslide: how much of gravity gets through, and what the water takes back
const RIDE = { start: 2.2, slip: 0.75, drag: 0.021, eye: 0.85, settle: 0.7 };
const WORLD_UP = new Vector3(0, 1, 0);

function deadZone(value: number): number {
  if (Math.abs(value) < THUMBSTICK_DEAD_ZONE) return 0;
  // Rescale so the stick ramps from 0 at the edge of the dead zone rather than
  // jumping straight to 0.15 worth of speed.
  const scaled = (Math.abs(value) - THUMBSTICK_DEAD_ZONE) / (1 - THUMBSTICK_DEAD_ZONE);
  return Math.sign(value) * scaled;
}

/** Seconds of walking in one frame, at most: half a metre, which is less than a wall keeps people away on both sides. */
const LONGEST_STEP = 0.1;
/** The same in metres on the plan. Where a level bends, they aren't the same metres. */
const LONGEST_STRIDE = 0.5;

export function FirstPersonController({
  maze,
  cellSize,
  pillars,
  doors,
  stack,
  layout,
  position,
  initialRotation,
  onPositionChange,
  onRotationChange,
  onDoorCollision,
}: FirstPersonControllerProps) {
  const { camera, scene } = useThree();
  const moveState = useRef({
    forward: false,
    backward: false,
    left: false,
    right: false,
  });
  const mouseState = useRef({
    isPointerLocked: false,
    sensitivity: 0.002,
  });
  const rotationState = useRef({
    rotateLeft: false,
    rotateRight: false,
  });
  const euler = useRef(
    initialRotation
      ? new Euler(initialRotation.x, initialRotation.y, initialRotation.z, "YXZ")
      : new Euler(0, 0, 0, "YXZ")
  );
  const levelingState = useRef({
    isLeveling: false,
    levelingSpeed: 2.0, // radians per second
    targetX: 0,
  });

  const moveSpeed = 5;
  const currentPosition = useRef(position.clone());
  const fall = useRef(standing());
  const fade = useRef(0);
  const heldYaw = useRef(0);
  const blink = useRef(0);
  const wasHeld = useRef(false);
  // Metres the player is standing below the deck, in a pool
  const sink = useRef(0);
  const swell = useRef(0);
  const sway = useRef(0);
  // Positions here are on the plan. On a level that bends, only the camera isn't.
  const { water, bend: curve, live } = layout;
  const lowered = layout.stoop ?? 0;
  const cellOf = (v: number) => Math.floor(v / cellSize);
  // Levels with ledges: height of the ground underfoot, or of the feet on the way down
  const feet = useRef(layout.floorAt(cellOf(position.x), cellOf(position.z)));
  const falling = useRef(0);
  const ride = useRef<{ slide: Slide; s: number; speed: number; time: number; x: number; z: number; eye: number } | null>(null);
  // Speed carried off the end of a slide, until the water has taken it
  const coast = useRef({ x: 0, z: 0 });

  // --- WebXR ---------------------------------------------------------------
  // In a session three drives the camera from the headset pose, so moving the
  // camera does nothing. The player is moved by transforming the rig (XROrigin)
  // the XR camera hangs off instead; the head is then wherever the rig plus the
  // player's real-world pose put it.
  const session = useXR((xr) => xr.session);
  const originRef = useRef<Group>(null);
  const leftController = useXRInputSourceState("controller", "left");
  const rightController = useXRInputSourceState("controller", "right");
  // Mirrored into a ref so the pointer-lock listeners (bound once) can tell
  // whether a session is running without being torn down and rebuilt.
  const sessionRef = useRef<XRSession | undefined>(undefined);
  const needsRecenter = useRef(false);
  const needsDesktopResync = useRef(false);
  // Last head position known to be out of a wall, so physically walking into
  // one can be undone.
  const lastLegalHead = useRef(new Vector3());
  const xrScratch = useRef({
    headWorld: new Vector3(),
    headQuat: new Quaternion(),
    originQuat: new Quaternion(),
    forward: new Vector3(),
    right: new Vector3(),
    velocity: new Vector3(),
    testPosition: new Vector3(),
  });

  useEffect(() => {
    if (initialRotation) {
      camera.quaternion.setFromEuler(euler.current);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    sessionRef.current = session;
    if (session != null) {
      // Place the rig on the next frame that carries a real head pose.
      needsRecenter.current = true;
    } else {
      needsDesktopResync.current = true;
    }
  }, [session]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      switch (event.code) {
        case "KeyW":
        case "ArrowUp":
          moveState.current.forward = true;
          break;
        case "KeyS":
        case "ArrowDown":
          moveState.current.backward = true;
          break;
        case "KeyA":
          moveState.current.left = true;
          break;
        case "KeyD":
          moveState.current.right = true;
          break;
        case "ArrowLeft":
          rotationState.current.rotateLeft = true;
          break;
        case "ArrowRight":
          rotationState.current.rotateRight = true;
          break;
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      switch (event.code) {
        case "KeyW":
        case "ArrowUp":
          moveState.current.forward = false;
          break;
        case "KeyS":
        case "ArrowDown":
          moveState.current.backward = false;
          break;
        case "KeyA":
          moveState.current.left = false;
          break;
        case "KeyD":
          moveState.current.right = false;
          break;
        case "ArrowLeft":
          rotationState.current.rotateLeft = false;
          break;
        case "ArrowRight":
          rotationState.current.rotateRight = false;
          break;
      }
    };

    const handleMouseMove = (event: MouseEvent) => {
      if (!mouseState.current.isPointerLocked || sessionRef.current != null) return;

      euler.current.setFromQuaternion(camera.quaternion);
      euler.current.y -= event.movementX * mouseState.current.sensitivity;
      euler.current.x -= event.movementY * mouseState.current.sensitivity;
      euler.current.x = Math.max(
        -Math.PI / 2,
        Math.min(Math.PI / 2, euler.current.x)
      );
      camera.quaternion.setFromEuler(euler.current);

      if (onRotationChange) {
        onRotationChange(euler.current.clone());
      }
    };

    const handlePointerLockChange = () => {
      const wasPointerLocked = mouseState.current.isPointerLocked;
      mouseState.current.isPointerLocked =
        document.pointerLockElement === document.body;

      // Start leveling when exiting pointer lock
      if (wasPointerLocked && !mouseState.current.isPointerLocked) {
        levelingState.current.isLeveling = true;
        levelingState.current.targetX = 0;
      }
    };

    const handleClick = () => {
      // The headset owns the view during a session, and asking for pointer lock
      // from inside one throws a WrongDocumentError.
      if (sessionRef.current != null) return;
      if (!mouseState.current.isPointerLocked) {
        document.body.requestPointerLock();
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("keyup", handleKeyUp);
    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("pointerlockchange", handlePointerLockChange);
    document.addEventListener("click", handleClick);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("keyup", handleKeyUp);
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener(
        "pointerlockchange",
        handlePointerLockChange
      );
      document.removeEventListener("click", handleClick);
    };
  }, [camera]);

  // `from` is where the player is standing now. Only multi-storey levels need
  // it: there you must be able to back away from an edge you are already over.
  const checkCollision = (newPosition: Vector3, from: Vector3): boolean => {
    if (stack) {
      return stack.blocked(newPosition.x, newPosition.z, currentPosition.current.y - EYE_HEIGHT, from.x, from.z);
    }

    // Convert world position to maze coordinates
    // Account for the fact that maze cells are centered at (x+0.5)*cellSize, (z+0.5)*cellSize
    const mazeX = Math.floor(newPosition.x / cellSize);
    const mazeZ = Math.floor(newPosition.z / cellSize);

    // Check if outside maze boundaries
    if (
      mazeX < 0 ||
      mazeX >= maze.length ||
      mazeZ < 0 ||
      mazeZ >= maze[0].length
    ) {
      return true;
    }

    const cell = maze[mazeX][mazeZ];

    // Get local position within the cell (0 to cellSize)
    const localX = newPosition.x - mazeX * cellSize;
    const localZ = newPosition.z - mazeZ * cellSize;

    const buffer = BODY;

    // Check collision with walls
    if (cell.walls.north && localZ < buffer) return true;
    if (cell.walls.south && localZ > cellSize - buffer) return true;
    if (cell.walls.west && localX < buffer) return true;
    if (cell.walls.east && localX > cellSize - buffer) return true;

    if (layout.restless && hitsPartition(layout.restless, cellSize, newPosition.x, newPosition.z, buffer)) return true;
    if (layout.relief && hitsLedge(layout, newPosition.x, newPosition.z, feet.current, buffer)) return true;
    // The end of a slide hangs low over the water. Anyone already under it can leave.
    if (layout.slides) {
      const near = slideNear(layout.slides, newPosition.x, newPosition.z, feet.current - sink.current);
      if (near < 1.1 && near < slideNear(layout.slides, from.x, from.z, feet.current - sink.current)) return true;
    }
    if (hitsArch(layout, newPosition.x, newPosition.z, buffer)) return true;
    // Anyone already up against something can always back away from it
    if (layout.props) {
      const near = layout.props.gap(newPosition.x, newPosition.z, feet.current);
      if (near < buffer && near < layout.props.gap(from.x, from.z, feet.current)) return true;
    }
    if (live?.blocks(newPosition.x, newPosition.z, from.x, from.z)) return true;

    // Freestanding open-plan columns (axis-aligned boxes)
    if (pillars) {
      for (const p of pillars) {
        const half = p.size / 2 + buffer;
        if (
          Math.abs(newPosition.x - p.x) < half &&
          Math.abs(newPosition.z - p.z) < half
        ) {
          return true;
        }
      }
    }

    return false;
  };

  // The door in front of the player, if one is within arm's reach, is offered to
  // them. It doesn't open until they say so.
  const reachForDoor = (at: Vector3, lookX: number, lookZ: number) => {
    let nearest: { door: DoorPlacement; angle: number; away: number } | null = null;
    for (const door of doors) {
      if (door.shut?.()) continue;
      if (stack && Math.abs(door.position.y - (currentPosition.current.y - 0.4)) > 1) continue;
      const { x, z } = door.normal ?? (door.axis === "x" ? { x: 1, z: 0 } : { x: 0, z: 1 });
      const [dx, dz] = [at.x - door.position.x, at.z - door.position.z];
      const out = dx * x + dz * z;
      const side = Math.sign(out) || 1;
      if (Math.abs(out) >= DOOR_REACH || Math.abs(dx * z - dz * x) >= Math.min(door.reach ?? DOOR_WIDTH, DOOR_WIDTH)) continue;
      // Behind them, or only there from the other side
      if ((lookX * x + lookZ * z) * side > -0.3 || (door.oneSided && out < 0)) continue;
      if (!nearest || Math.abs(out) < nearest.away) nearest = { door, angle: Math.atan2(x * side, z * side), away: Math.abs(out) };
    }
    if (!nearest) return withdrawDoor();
    const { door, angle } = nearest;
    offerDoor(door, () => onDoorCollision?.(door.position, angle, door.id));
  };

  // Stand on, climb or fall past whatever is under (x, z), and return the new
  // eye height. A long enough fall ends with waking up on some other floor.
  const settle = (x: number, z: number, delta: number, timing: typeof FALL): Vector3 | null => {
    if (!stack) return null;
    const period = stack.storeys * stack.rise;
    const feet = stepFeet(stack, fall.current, x, z, currentPosition.current.y - EYE_HEIGHT, delta, timing);
    currentPosition.current.y = wrapHeight(feet, period) + EYE_HEIGHT;
    fade.current = fall.current.fade;
    if (fall.current.fade < 1) return null;
    const spot = stack.randomFloor();
    fall.current = { ...standing(), fade: 1 };
    return new Vector3(spot.x, spot.y + EYE_HEIGHT, spot.z);
  };

  // Tunnels have curved walls, so rather than stopping the player they turn them
  const bend = (x: number, z: number): [number, number] => {
    const [cx, cz] = [cellOf(x), cellOf(z)];
    const code = layout.tunnelAt(cx, cz);
    if (!code) return [x, z];
    const [lx, lz] = keepInTunnel(code, cellSize, x - cx * cellSize, z - cz * cellSize, BODY);
    return [cx * cellSize + lx, cz * cellSize + lz];
  };

  // Get into the slide at (x, z), if there is one there and the player isn't already in it
  const board = (x: number, z: number, eye: number) => {
    if (ride.current || !layout.slides || falling.current > 0) return;
    const slide = slideFrom(layout.slides, x, z, feet.current);
    if (!slide) return;
    const [top] = slide.points;
    ride.current = { slide, s: Math.hypot(x - top.x, z - top.z), speed: RIDE.start, time: 0, x, z, eye };
  };

  // Carry whoever is in a slide on down it. `turn` is how much of the bend to take
  // the view round, facing `yaw`, and `lean` how far to be thrown up the outside.
  const glide = (r: NonNullable<typeof ride.current>, delta: number, yaw: number, leaning: number) => {
    const dt = Math.min(delta, 0.05);
    const before = slideAt(r.slide, r.s);
    const ahead = slideAt(r.slide, r.s + 0.5);
    r.speed += (GRAVITY * RIDE.slip * Math.max(0, before.y - ahead.y) * 2 - RIDE.drag * r.speed * r.speed) * dt;
    r.speed = Math.max(1.5, r.speed);
    r.s += r.speed * dt;
    r.time += dt;
    const at = slideAt(r.slide, r.s);
    const settled = Math.min(1, r.time / RIDE.settle);
    const seated = settled * settled * (3 - 2 * settled);
    const lean = Math.max(-0.32, Math.min(0.32, at.curve * r.speed * r.speed * 0.022)) * seated * leaning;
    const hold = 1 - Math.exp(-6 * dt * (1 + r.time * 4));
    r.x += (at.x + Math.cos(at.yaw) * lean - r.x) * hold + (at.x - before.x) * (1 - hold);
    r.z += (at.z - Math.sin(at.yaw) * lean - r.z) * hold + (at.z - before.z) * (1 - hold);
    let turn = at.yaw - before.yaw;
    if (r.time < 1.2) {
      // Feet first
      const off = at.yaw - yaw;
      turn += Math.atan2(Math.sin(off), Math.cos(off)) * (1 - Math.exp(-3 * dt));
    }
    if (r.s >= r.slide.length) {
      coast.current = { x: -Math.sin(at.yaw) * r.speed, z: -Math.cos(at.yaw) * r.speed };
      ride.current = null;
      feet.current = layout.floorAt(cellOf(r.x), cellOf(r.z));
      falling.current = 0;
    }
    return { turn, seated, bottom: at.y, rise: Math.abs(lean) * 0.2 };
  };

  // What's left of the speed off the end of a slide, as a step for this frame
  const carry = (delta: number, step: Vector3) => {
    const { x, z } = coast.current;
    if (!x && !z) return;
    step.x += x * delta;
    step.z += z * delta;
    const slow = Math.hypot(x, z) < 0.05 ? 0 : Math.exp(-2.2 * delta);
    coast.current = { x: x * slow, z: z * slow };
  };

  // Sat in a slide the player only gets to look around. True until it lets go of them.
  const slideDown = (delta: number): boolean => {
    const { current: p } = currentPosition;
    board(p.x, p.z, p.y - feet.current);
    const { current: r } = ride;
    if (!r) return false;
    euler.current.setFromQuaternion(camera.quaternion);
    const { turn, seated, bottom, rise } = glide(r, delta, euler.current.y, 1);
    p.set(r.x, bottom + r.eye + (RIDE.eye - r.eye) * seated + rise, r.z);
    euler.current.y += turn;
    camera.quaternion.setFromEuler(euler.current);
    onRotationChange?.(euler.current.clone());
    // Under, before coming up again
    if (!ride.current) sink.current = 1.65;
    return ride.current !== null;
  };

  // Over a ledge there is only down. Returns whether the player is in the air.
  const drop = (x: number, z: number, delta: number): boolean => {
    const ground = layout.floorAt(cellOf(x), cellOf(z));
    if (feet.current <= ground) {
      falling.current = 0;
      feet.current = ground;
      return false;
    }
    // Stepped into a slide, which takes over from here
    if (falling.current === 0 && layout.slides && slideFrom(layout.slides, x, z, feet.current)) return false;
    falling.current += GRAVITY * Math.min(delta, 0.05);
    feet.current -= falling.current * Math.min(delta, 0.05);
    if (feet.current > ground) return true;
    // Go in deep, and bob back up
    if (water && water.depthAt(x, z) > 0.8) sink.current = Math.min(1.55, water.sinkAt(x, z) + falling.current * 0.03);
    feet.current = ground;
    falling.current = 0;
    return false;
  };

  // Having gone over a ledge, get clear of its face. Left overlapping it, the player
  // would be inside a wall at the bottom, with every way out of it blocked.
  const shove = (x: number, z: number, most: number): [number, number] => {
    const height = falling.current > 0 ? feet.current : feet.current + 0.3;
    const [tx, tz] = clearOfLedges(layout, x, z, height, BODY);
    const step = (by: number) => Math.max(-most, Math.min(most, by));
    return [x + step(tx - x), z + step(tz - z)];
  };

  // Down the steps into a pool, or off the edge of it, and out again. Returns how
  // far the view drops, with a slow swell once there's nothing to stand on.
  const wade = (x: number, z: number, delta: number): number => {
    if (!water) return 0;
    const target = falling.current > 0 || feet.current > layout.floorAt(cellOf(x), cellOf(z)) ? 0 : water.sinkAt(x, z);
    sink.current += (target - sink.current) * (1 - Math.exp(-7 * delta));
    const floating = Math.max(0, water.depthAt(x, z) - target);
    swell.current += delta;
    return sink.current + Math.min(1, floating) * 0.035 * Math.sin(swell.current * 1.5);
  };
  // Water up to the chest is slow going
  const drag = () => 1 - 0.4 * Math.min(1, sink.current);

  // Turn the rig about the head rather than about its own origin, so the world
  // spins around the player instead of swinging them through an arc whenever
  // they've walked away from where the session started.
  const rotateRigAroundHead = (origin: Group, angle: number, headX: number, headZ: number) => {
    const dx = origin.position.x - headX;
    const dz = origin.position.z - headZ;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    origin.position.x = headX + dx * cos + dz * sin;
    origin.position.z = headZ - dx * sin + dz * cos;
    origin.rotation.y += angle;
    origin.updateMatrixWorld();
  };

  const updateXR = (delta: number, frame: XRFrame | undefined) => {
    const origin = originRef.current;
    // Without an XRFrame the camera still holds last frame's pose (or none at
    // all on the first frame of a session) — nothing worth reacting to.
    if (origin == null || frame == null) return;

    const { headWorld, headQuat, originQuat, forward, right, velocity, testPosition } =
      xrScratch.current;

    // camera.matrix is this frame's head pose in the rig's reference space,
    // but matrixWorld still holds last frame's — compose it by hand off a
    // freshly updated rig.
    origin.updateMatrixWorld();
    origin.getWorldQuaternion(originQuat);
    headQuat.setFromRotationMatrix(camera.matrix).premultiply(originQuat);
    headWorld.setFromMatrixPosition(camera.matrix).applyMatrix4(origin.matrixWorld);

    forward.set(0, 0, -1).applyQuaternion(headQuat);
    forward.y = 0;
    if (forward.lengthSq() < 1e-6) {
      // Head pointed straight up or down: fall back to the top of the skull.
      forward.set(0, 1, 0).applyQuaternion(headQuat);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
    }
    forward.normalize();
    let yaw = Math.atan2(-forward.x, -forward.z);
    // Where the plan position came from, so that the rig can be put right at the end
    if (curve && !needsRecenter.current) [headWorld.x, headWorld.z] = curve.plan(headWorld.x, headWorld.z);

    if (needsRecenter.current) {
      // Drop the player where the maze says they start, facing the way it says,
      // by moving the world under them rather than teleporting the headset.
      rotateRigAroundHead(origin, euler.current.y - yaw, headWorld.x, headWorld.z);
      const { x, z } = currentPosition.current;
      const [wx, wz] = curve ? curve.point(x, z) : [x, z];
      origin.position.x += wx - headWorld.x;
      origin.position.z += wz - headWorld.z;
      if (stack) origin.position.y = currentPosition.current.y - EYE_HEIGHT;
      origin.updateMatrixWorld();
      lastLegalHead.current.set(currentPosition.current.x, 0, currentPosition.current.z);
      needsRecenter.current = false;
      return;
    }

    // Whatever has hold of them takes the rig along. It stays put in front of them, whatever goes past.
    const held = live?.held();
    if (held) {
      withdrawDoor();
      const [hx, hz] = curve ? curve.point(headWorld.x, headWorld.z) : [headWorld.x, headWorld.z];
      // Turned to face it in the dark, and then turned with it
      if (!wasHeld.current) blink.current = 1;
      rotateRigAroundHead(origin, held.yaw - (wasHeld.current ? heldYaw.current : yaw), hx, hz);
      origin.position.x += held.world[0] - hx;
      origin.position.z += held.world[1] - hz;
      origin.position.y = EYE_HEIGHT + held.lift - camera.matrix.elements[13];
      origin.updateMatrixWorld();
      heldYaw.current = held.yaw;
      wasHeld.current = true;
      [currentPosition.current.x, currentPosition.current.z] = held.plan;
      lastLegalHead.current.set(held.plan[0], 0, held.plan[1]);
      onPositionChange(currentPosition.current);
      euler.current.set(0, held.yaw, 0);
      onRotationChange?.(euler.current);
      return;
    }
    if (wasHeld.current) {
      wasHeld.current = false;
      origin.position.y = 0;
      origin.updateMatrixWorld();
    }

    // Down a slide it is the rig that rides, so that leaning and looking about work as
    // they do anywhere else. No being thrown about, and the horizon stays level.
    board(headWorld.x, headWorld.z, camera.matrix.elements[13]);
    if (ride.current) {
      withdrawDoor();
      const r = ride.current;
      const { x, z } = r;
      const { turn, seated, bottom } = glide(r, delta, yaw, 0);
      rotateRigAroundHead(origin, turn, x, z);
      origin.position.x += r.x - x;
      origin.position.z += r.z - z;
      // Sitting down, for somebody who may well be standing up
      const lowered = Math.max(0, r.eye - RIDE.eye) * seated;
      origin.position.y = bottom - lowered;
      origin.updateMatrixWorld();
      headWorld.setFromMatrixPosition(camera.matrix).applyMatrix4(origin.matrixWorld);
      // Into the water from the height the slide left off at
      if (!ride.current) sink.current = lowered - (bottom - feet.current);
      fade.current = 0;
      currentPosition.current.set(headWorld.x, bottom + EYE_HEIGHT, headWorld.z);
      lastLegalHead.current.set(headWorld.x, 0, headWorld.z);
      onPositionChange(currentPosition.current);
      euler.current.set(0, yaw + turn, 0);
      onRotationChange?.(euler.current);
      return;
    }

    // Undo any real-world walking that put the head inside a wall. The rig
    // slides so the head lands back where it was last legal — the maze stays
    // solid even for someone with a large play space.
    if (checkCollision(headWorld, lastLegalHead.current)) {
      origin.position.x += lastLegalHead.current.x - headWorld.x;
      origin.position.z += lastLegalHead.current.z - headWorld.z;
      origin.updateMatrixWorld();
      headWorld.x = lastLegalHead.current.x;
      headWorld.z = lastLegalHead.current.z;
    }

    // Right stick: yaw only. Its Y axis is deliberately ignored — pitch belongs
    // to the neck, and rolling the horizon is what makes people ill.
    const turnInput = deadZone(rightController?.gamepad[THUMBSTICK]?.xAxis ?? 0);
    if (turnInput !== 0) {
      // Stick right turns right, which is a *negative* rotation about +Y.
      rotateRigAroundHead(origin, -turnInput * XR_TURN_SPEED * delta, headWorld.x, headWorld.z);
      origin.getWorldQuaternion(originQuat);
      headQuat.setFromRotationMatrix(camera.matrix).premultiply(originQuat);
      forward.set(0, 0, -1).applyQuaternion(headQuat);
      forward.y = 0;
      if (forward.lengthSq() < 1e-6) forward.set(0, 0, -1);
      forward.normalize();
      yaw = Math.atan2(-forward.x, -forward.z);
    }

    // Left stick: walk and strafe, relative to where the head is looking.
    // Thumbstick Y is negative away from the player, so negate it for forward.
    const strafeInput = deadZone(leftController?.gamepad[THUMBSTICK]?.xAxis ?? 0);
    const walkInput = -deadZone(leftController?.gamepad[THUMBSTICK]?.yAxis ?? 0);

    velocity.set(0, 0, 0);
    const coasting = coast.current.x !== 0 || coast.current.z !== 0;
    if (walkInput !== 0 || strafeInput !== 0 || coasting) {
      right.crossVectors(forward, WORLD_UP).normalize();
      velocity.addScaledVector(forward, walkInput);
      velocity.addScaledVector(right, strafeInput);
      // Analog sticks give partial speed; a fully deflected diagonal shouldn't
      // outrun a straight sprint.
      if (velocity.lengthSq() > 1) velocity.normalize();
      velocity.multiplyScalar(XR_MOVE_SPEED * drag() * delta);
      if (curve) [velocity.x, velocity.z] = curve.unbend(headWorld.x, headWorld.z, velocity.x, velocity.z);
      velocity.clampLength(0, LONGEST_STRIDE);
      carry(delta, velocity);

      if (stack) {
        const [x, z] = stack.move(headWorld.x, headWorld.z, velocity.x, velocity.z, currentPosition.current.y - EYE_HEIGHT);
        origin.position.x += x - headWorld.x;
        origin.position.z += z - headWorld.z;
        headWorld.x = x;
        headWorld.z = z;
        velocity.set(0, 0, 0);
      }
      testPosition.copy(headWorld);
      testPosition.x += velocity.x;
      if (!checkCollision(testPosition, headWorld)) {
        origin.position.x += velocity.x;
        headWorld.x = testPosition.x;
      }
      testPosition.copy(headWorld);
      testPosition.z += velocity.z;
      if (!checkCollision(testPosition, headWorld)) {
        origin.position.z += velocity.z;
        headWorld.z = testPosition.z;
      }
      const [bx, bz] = bend(headWorld.x, headWorld.z);
      origin.position.x += bx - headWorld.x;
      origin.position.z += bz - headWorld.z;
      headWorld.x = bx;
      headWorld.z = bz;
      origin.updateMatrixWorld();
    }

    if (stack) {
      const woke = settle(headWorld.x, headWorld.z, delta, XR_FALL);
      if (woke) {
        origin.position.x += woke.x - headWorld.x;
        origin.position.z += woke.z - headWorld.z;
        headWorld.x = woke.x;
        headWorld.z = woke.z;
        currentPosition.current.y = woke.y;
      }
      const feet = currentPosition.current.y - EYE_HEIGHT;
      origin.position.y = feet - stack.stoop(headWorld.x, headWorld.z, feet);
      origin.updateMatrixWorld();
    }

    if (layout.relief) {
      // Falling isn't something to do to someone in a headset: blink, and be down
      if (drop(headWorld.x, headWorld.z, delta)) {
        feet.current = layout.floorAt(cellOf(headWorld.x), cellOf(headWorld.z));
        falling.current = 0;
        fade.current = 1;
      } else fade.current = Math.max(0, fade.current - delta / 0.5);
      // All at once, while it's dark
      const [sx, sz] = shove(headWorld.x, headWorld.z, Infinity);
      origin.position.x += sx - headWorld.x;
      origin.position.z += sz - headWorld.z;
      headWorld.x = sx;
      headWorld.z = sz;
      currentPosition.current.y = feet.current + EYE_HEIGHT;
      origin.position.y = feet.current;
      origin.updateMatrixWorld();
    }
    if (water) {
      // Nobody gets to put their head under: there is nothing down there to see
      const down = wade(headWorld.x, headWorld.z, delta);
      const surface = down > WATER_DROP ? 0.2 - WATER_DROP - camera.matrix.elements[13] : -Infinity;
      origin.position.y = feet.current + Math.max(-down, surface);
      origin.updateMatrixWorld();
    }

    const moved = live?.move(headWorld.x, headWorld.z);
    if (moved) {
      origin.position.x += moved[0] - headWorld.x;
      origin.position.z += moved[1] - headWorld.z;
      [headWorld.x, headWorld.z] = moved;
    }
    if (lowered) origin.position.y = -Math.min(lowered, Math.max(0, camera.matrix.elements[13] - (EYE_HEIGHT - lowered)));
    if (curve) {
      // Everything above moved the rig by plan metres. Put the head where that is.
      origin.updateMatrixWorld();
      testPosition.setFromMatrixPosition(camera.matrix).applyMatrix4(origin.matrixWorld);
      const [wx, wz] = curve.point(headWorld.x, headWorld.z);
      origin.position.x += wx - testPosition.x;
      origin.position.z += wz - testPosition.z;
    }
    if (curve || lowered || moved) origin.updateMatrixWorld();

    lastLegalHead.current.x = headWorld.x;
    lastLegalHead.current.z = headWorld.z;

    // Keep the rest of the game (lights, doors, saveState, the ASCII map) on
    // the same footing it has outside XR. Y stays at desktop eye height so a
    // saved link loads the same wherever it was made.
    currentPosition.current.x = headWorld.x;
    currentPosition.current.z = headWorld.z;
    onPositionChange(currentPosition.current);
    const [lookX, lookZ] = curve ? curve.unbend(headWorld.x, headWorld.z, forward.x, forward.z) : [forward.x, forward.z];
    reachForDoor(headWorld, lookX, lookZ);

    euler.current.set(0, yaw, 0);
    if (onRotationChange) {
      // Reused instance: consumers only read it, and a fresh Euler per frame at
      // 90Hz is garbage the headset can't afford.
      onRotationChange(euler.current);
    }
  };

  useFrame((_, elapsed, frame) => {
    // After a stall, carry on from where they were. All of it in one step is far enough to miss a door, and the wall it's in.
    const delta = Math.min(elapsed, LONGEST_STEP);
    blink.current = Math.max(0, blink.current - delta / 0.45);

    // Handle keyboard object detection (? key)
    if ((window as any).pendingDetection) {
      const detectionInfo = (window as any).pendingDetection;
      delete (window as any).pendingDetection;

      // Create raycaster for detection
      const raycaster = new Raycaster();
      const mouse = new Vector2(detectionInfo.x, detectionInfo.y);
      raycaster.setFromCamera(mouse, camera);

      // Get all objects in the scene
      if (scene) {
        const intersects = raycaster.intersectObjects(scene.children, true);

        if (intersects.length > 0) {
          const clickedObject = intersects[0].object;
          const objectName = clickedObject.constructor.name;
          const objectKey = (clickedObject as any).key || "no-key";
          // Walls are merged into blocks, so doors are found by where the ray landed.
          const { point } = intersects[0];
          const door = doors.find(
            (d) => {
              const [x, z] = curve ? curve.point(d.position.x, d.position.z) : [d.position.x, d.position.z];
              return Math.hypot(x - point.x, z - point.z) < cellSize * 0.12;
            }
          );
          const userData = door ? { isDoor: true, position: door.position } : clickedObject.userData;

          console.log("Object in crosshairs:", {
            name: objectName,
            key: objectKey,
            userData: userData,
            position: clickedObject.position,
            distance: intersects[0].distance,
          });
        } else {
          console.log("No object in crosshairs");
        }
      }
    }

    if (session != null) {
      updateXR(delta, frame);
      return;
    }

    // Coming back out of a session: the mouse-look euler has been tracking the
    // headset, so hand it to the camera before the desktop path resumes.
    if (needsDesktopResync.current) {
      needsDesktopResync.current = false;
      camera.quaternion.setFromEuler(euler.current);
    }

    // Handle keyboard rotation
    const rotationSpeed = 2.0; // radians per second

    // Handle camera leveling when exiting mouse look
    if (levelingState.current.isLeveling) {
      euler.current.setFromQuaternion(camera.quaternion);

      const deltaX = levelingState.current.targetX - euler.current.x;
      const absDeltaX = Math.abs(deltaX);

      // If we're close enough to the target, snap to it and stop leveling
      if (absDeltaX < 0.01) {
        euler.current.x = levelingState.current.targetX;
        levelingState.current.isLeveling = false;
      } else {
        // Move towards the target at a consistent speed
        const direction = Math.sign(deltaX);
        const moveAmount = Math.min(
          absDeltaX,
          levelingState.current.levelingSpeed * delta
        );
        euler.current.x += direction * moveAmount;
      }

      camera.quaternion.setFromEuler(euler.current);

      if (onRotationChange) {
        onRotationChange(euler.current.clone());
      }
    }
    // Handle keyboard rotation (only if not leveling)
    else if (
      rotationState.current.rotateLeft ||
      rotationState.current.rotateRight
    ) {
      euler.current.setFromQuaternion(camera.quaternion);
      if (rotationState.current.rotateLeft) {
        euler.current.y += rotationSpeed * delta;
      }
      if (rotationState.current.rotateRight) {
        euler.current.y -= rotationSpeed * delta;
      }
      camera.quaternion.setFromEuler(euler.current);

      if (onRotationChange) {
        onRotationChange(euler.current.clone());
      }
    }

    const held = live?.held();
    if (held) {
      withdrawDoor();
      euler.current.setFromQuaternion(camera.quaternion);
      const turn = wasHeld.current ? held.yaw - heldYaw.current : 0;
      euler.current.y += Math.atan2(Math.sin(turn), Math.cos(turn));
      if (held.time < 0.7) {
        // Made to look at it. After that they can look where they like.
        const off = held.yaw - euler.current.y;
        const k = 1 - Math.exp(-9 * delta);
        euler.current.y += Math.atan2(Math.sin(off), Math.cos(off)) * k;
        euler.current.x -= euler.current.x * k;
      }
      camera.quaternion.setFromEuler(euler.current);
      onRotationChange?.(euler.current.clone());
      heldYaw.current = held.yaw;
      wasHeld.current = true;
      [currentPosition.current.x, currentPosition.current.z] = held.plan;
      camera.position.set(held.world[0], currentPosition.current.y + held.lift, held.world[1]);
      onPositionChange(currentPosition.current);
      return;
    }
    wasHeld.current = false;

    if (slideDown(delta)) {
      withdrawDoor();
      camera.position.copy(currentPosition.current);
      onPositionChange(currentPosition.current);
      return;
    }

    const direction = new Vector3();
    const right = new Vector3();

    // Get camera direction but flatten Y to move on ground plane
    camera.getWorldDirection(direction);
    direction.y = 0;
    direction.normalize();

    // Calculate right vector
    right.crossVectors(camera.up, direction).normalize();

    const velocity = new Vector3();

    if (moveState.current.forward) velocity.add(direction);
    if (moveState.current.backward) velocity.sub(direction);
    if (moveState.current.left) velocity.add(right);
    if (moveState.current.right) velocity.sub(right);

    // Only normalize if there's movement to avoid NaN
    if (velocity.length() > 0) {
      velocity.normalize().multiplyScalar(moveSpeed * drag() * delta);

      if (curve) {
        const { x, z } = currentPosition.current;
        [velocity.x, velocity.z] = curve.unbend(x, z, velocity.x, velocity.z);
        velocity.clampLength(0, LONGEST_STRIDE);
      }
    }

    carry(delta, velocity);

    if (stack) {
      const { x, y, z } = currentPosition.current;
      [currentPosition.current.x, currentPosition.current.z] = stack.move(x, z, velocity.x, velocity.z, y - EYE_HEIGHT);
      velocity.set(0, 0, 0);
    }
    const newPosition = currentPosition.current.clone().add(velocity);

    // Test X movement
    const testPositionX = currentPosition.current.clone();
    testPositionX.x = newPosition.x;
    if (!checkCollision(testPositionX, currentPosition.current)) {
      currentPosition.current.x = newPosition.x;
    }

    // Test Z movement
    const testPositionZ = currentPosition.current.clone();
    testPositionZ.z = newPosition.z;
    if (!checkCollision(testPositionZ, currentPosition.current)) {
      currentPosition.current.z = newPosition.z;
    }

    if (layout.relief) {
      const { current: p } = currentPosition;
      [p.x, p.z] = bend(p.x, p.z);
      drop(p.x, p.z, delta);
      [p.x, p.z] = shove(p.x, p.z, SHOVE_SPEED * delta);
      p.y = feet.current + EYE_HEIGHT;
    }

    const woke = settle(currentPosition.current.x, currentPosition.current.z, delta, FALL);
    if (woke) currentPosition.current.copy(woke);
    const moved = live?.move(currentPosition.current.x, currentPosition.current.z);
    if (moved) [currentPosition.current.x, currentPosition.current.z] = moved;

    camera.position.copy(currentPosition.current);
    if (stack) camera.position.y -= stack.stoop(camera.position.x, camera.position.z, camera.position.y - EYE_HEIGHT);
    camera.position.y -= wade(currentPosition.current.x, currentPosition.current.z, delta) + lowered;
    if (curve) [camera.position.x, camera.position.z] = curve.point(currentPosition.current.x, currentPosition.current.z);
    // Only on a screen. In a headset the floor staying put is the kindest thing about it.
    if (layout.sway) {
      const t = (sway.current += Math.min(delta, 0.1));
      camera.position.x += layout.sway * (0.022 * Math.sin(t * 1.9) + 0.012 * Math.sin(t * 5.3 + 1));
      camera.position.y += layout.sway * 0.008 * Math.sin(t * 7.1);
    }
    onPositionChange(currentPosition.current);
    const { x, z } = currentPosition.current;
    const [lookX, lookZ] = curve ? curve.unbend(x, z, direction.x, direction.z) : [direction.x, direction.z];
    reachForDoor(currentPosition.current, lookX, lookZ);
  });

  // The rig the XR camera hangs off. Inert outside a session.
  return (
    <>
      <XROrigin ref={originRef} />
      {(stack || layout.relief) && <ScreenFade amount={fade} />}
      {live && <ScreenFade amount={blink} />}
    </>
  );
}
