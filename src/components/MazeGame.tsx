import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { Canvas } from "@react-three/fiber";
import { XR, createXRStore, IfInSessionMode } from "@react-three/xr";
import { Vector3, Euler, ACESFilmicToneMapping } from "three";
import { MazeGenerator, type MazeCell } from "../utils/mazeGenerator";
import { Maze3D } from "./Maze3D";
import { FirstPersonController } from "./FirstPersonController";
import { Flashlight } from "./Flashlight";
import { RightControllerFlashlight, RightHandFlashlight } from "./HandFlashlight";
import { FlashlightContext } from "../hooks/useFlashlight";
import { buildMazeLayout } from "../render/mazeLayout";
import { makeSeededRandom } from "../utils/seededRandom";
import { storeMazeData, listMazeDoors, numberOf, wallOf } from "../utils/doorUtils";
import { countArrival, countDeparture, readOrigins, readTally, takeLeft, wipeIfReset } from "../utils/doorTally";
import { apiDoorCollision } from "../handlers/apiDoorCollision";
import { type DoorCollisionContext } from "../handlers/types";
import { type LevelConfig } from "../types/LevelConfig";
import { PostEffects } from "../shaders/PostEffects";
import { type ParsedMap, directionToRotationY } from "../utils/asciiMapParser";
import { placeLights, placePorchLights, type LightFixture } from "../utils/lightPlacement";
import { carveChambers, thinColumns } from "../utils/chambers";
import { generateStack } from "../utils/stackGenerator";
import { buildStackLayout, listStackDoors, printStorey, stackEntrance, stackFixtures } from "../render/stackLayout";
import { openArches } from "../utils/arches";
import { makePools } from "../utils/pools";
import { makeSlides } from "../utils/slides";
import { carveRelief, darkness, guaranteeDoors } from "../utils/relief";
import { loosenWalls } from "../utils/restless";
import { Bend } from "../utils/bend";
import { applyPlan } from "../utils/floorplan";
import { placeProps } from "../render/props";
import { makeLive } from "../render/live";
import { applyOpenPlan, type Pillar } from "../utils/openPlan";

interface MazeGameProps {
  config: LevelConfig;
  // Random-mode props (used when mapData is absent):
  level?: string;
  seed?: string;
  // Map-mode props: when set, use a pre-parsed ASCII map and skip generation.
  mapName?: string;
  mapData?: ParsedMap;
}

function seedFromString(s: string): number {
  const n = parseInt(s, 10);
  if (!isNaN(n)) return n;
  // djb2 hash for named seeds like "house"
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = (((h << 5) + h) ^ s.charCodeAt(i)) >>> 0;
  }
  return h;
}

// Rendered only outside a headset: the post-processing composer and the
// head-mounted flashlight both assume a single flat framebuffer under our
// control, which is exactly what WebXR takes away.
const DESKTOP_ONLY = ["immersive-vr", "immersive-ar", "inline"] as const;

const MAZE_SIZE: [number, number] = [25, 25];

export function MazeGame({ config, level, seed: seedProp, mapName, mapData }: MazeGameProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  // Camera rotation lives in a ref, not state: the controller reports it on
  // every mousemove (hundreds/sec on fast mice), and pushing a fresh Euler
  // into state re-rendered the whole component tree per event — visible as
  // stutter while turning. Nothing needs rotation at render time; consumers
  // (saveState, door collisions, ASCII map) read the ref when called.
  const cameraRotationRef = useRef(new Euler(0, 0, 0, "YXZ"));
  const [forceReload, setForceReload] = useState(0);
  const [flashlightIntensity, setFlashlightIntensity] = useState(
    () => config.flashlight ?? 1
  );
  // What the switch turns it back on to
  const lastIntensity = useRef(config.flashlight || 1);
  const toggleFlashlight = useCallback(() => {
    setFlashlightIntensity((current) => {
      if (current > 0) lastIntensity.current = current;
      return current > 0 ? 0 : lastIntensity.current;
    });
  }, []);
  // Adding a light recompiles every material, so once it's in the scene it stays
  const flashlightUsed = useRef(false);
  if (flashlightIntensity > 0) flashlightUsed.current = true;
  const hasDarkCorners = config.layers ? config.layers.darkCorners !== 0 : Boolean(config.darkness || config.tunnels || config.bell || config.shy || config.negative);

  const [vrSupported, setVrSupported] = useState(false);

  // The instructions get out of the way while the mouse is captured.
  const [isPlaying, setIsPlaying] = useState(false);
  useEffect(() => {
    const update = () => setIsPlaying(document.pointerLockElement === document.body);
    document.addEventListener("pointerlockchange", update);
    return () => document.removeEventListener("pointerlockchange", update);
  }, []);

  // The right hand holds the flashlight; the left keeps its model but drops the
  // pointer rays, since nothing in the maze is clickable.
  const xrStore = useMemo(
    () =>
      createXRStore({
        controller: {
          left: { rayPointer: false, grabPointer: false },
          right: RightControllerFlashlight,
        },
        hand: {
          left: { rayPointer: false, grabPointer: false, touchPointer: false },
          right: RightHandFlashlight,
        },
      }),
    []
  );

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      navigator.xr
        ?.isSessionSupported("immersive-vr")
        .then((supported) => {
          if (!cancelled) setVrSupported(supported);
        })
        .catch(() => {});
    };
    check();
    // On localhost the library installs an emulated headset asynchronously;
    // ask again once it lands so the button shows up without a reload.
    const unsubscribe = xrStore.subscribe((state, prev) => {
      if (state.emulator !== prev.emulator) check();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [xrStore]);

  const cellSize = 4;
  const wallHeight = config.wallHeight ?? 3;
  const isMapMode = !!mapData;

  const { seed, initialPosition, initialRotation } = useMemo(() => {
    const urlParams = new URLSearchParams(window.location.search);
    const hashParam = urlParams.get("hash");

    if (hashParam) {
      try {
        const state = JSON.parse(atob(hashParam));
        if (
          state.seed &&
          typeof state.seed === "number" &&
          state.position &&
          typeof state.position.x === "number" &&
          typeof state.position.y === "number" &&
          typeof state.position.z === "number" &&
          state.rotation &&
          typeof state.rotation.x === "number" &&
          typeof state.rotation.y === "number" &&
          typeof state.rotation.z === "number"
        ) {
          storeMazeData({
            seed: state.seed,
            position: state.position,
            rotation: state.rotation,
          });
          return {
            seed: state.seed,
            initialPosition: new Vector3(
              state.position.x,
              state.position.y,
              state.position.z
            ),
            initialRotation: new Euler(
              state.rotation.x,
              state.rotation.y,
              state.rotation.z,
              "YXZ"
            ),
          };
        }
      } catch {
        // invalid hash param — ignore and fall through
      }
    }

    if (mapData && mapName) {
      const seedValue = seedFromString(mapName);
      const startX = mapData.start.x * cellSize + cellSize / 2;
      const startZ = mapData.start.z * cellSize + cellSize / 2;
      return {
        seed: seedValue,
        initialPosition: new Vector3(startX, 1.7, startZ),
        initialRotation: new Euler(0, directionToRotationY(mapData.start.direction), 0, "YXZ"),
      };
    }

    const seedValue = seedFromString(seedProp ?? "0");
    if (config.layers) {
      const entrance = stackEntrance(generateStack(seedValue, config, config.layers, cellSize));
      return {
        seed: seedValue,
        initialPosition: entrance.position,
        initialRotation: new Euler(0, entrance.yaw, 0, "YXZ"),
      };
    }
    const generator = new MazeGenerator(...(config.size ?? MAZE_SIZE), seedValue);
    generator.generate();
    const start = generator.getStartPosition();
    const [x, z, turn = 0] = config.plan?.start ?? [];
    return {
      seed: seedValue,
      initialPosition: x === undefined || z === undefined
        ? new Vector3(start.x, 1.7, start.z)
        : new Vector3((x + 0.5) * cellSize, 1.7, (z + 0.5) * cellSize),
      initialRotation: new Euler(0, (turn * Math.PI) / 180, 0, "YXZ"),
    };
  }, [forceReload, seedProp, mapName, mapData, config]);

  const stack = useMemo(
    () => (config.layers && !mapData ? generateStack(seed, config, config.layers, cellSize) : undefined),
    [seed, mapData, config]
  );

  const { maze, pillars, chambers, relief, arches, restless, start, plan } = useMemo(() => {
    if (mapData) return { maze: mapData.grid, pillars: [] as Pillar[] };

    const generator = new MazeGenerator(...(config.size ?? MAZE_SIZE), seed);
    const grid = generator.generate();
    // Before anything is opened up, or it would come out somewhere else
    const start = config.plan?.start
      ? { x: (config.plan.start[0] + 0.5) * cellSize, z: (config.plan.start[1] + 0.5) * cellSize }
      : generator.getStartPosition();
    const home = { x: Math.floor(start.x / cellSize), z: Math.floor(start.z / cellSize) };

    if (config.widerRooms) {
      const random = makeSeededRandom(seed ^ 0xdead);
      grid.forEach((row, x) => {
        row.forEach((cell, z) => {
          if (cell.walls.south && z < grid[0].length - 1) {
            if (random() < config.widerRoomFrequency) {
              cell.walls.south = false;
              grid[x][z + 1].walls.north = false;
            }
          }
          if (cell.walls.east && x < grid.length - 1) {
            if (random() < config.widerRoomFrequency) {
              cell.walls.east = false;
              grid[x + 1][z].walls.west = false;
            }
          }
        });
      });
    }

    const chambers = config.chambers && carveChambers(grid, seed ^ 0xca11, config.chambers, config.tiers && home);
    let pillars = config.openPlan
      ? applyOpenPlan(grid, seed ^ 0xb00c, config.openPlan, cellSize)
      : [];
    if (chambers) pillars = thinColumns(pillars, chambers.rooms, cellSize, seed ^ 0xc01);
    const relief = config.tiers || config.tunnels
      ? carveRelief(grid, seed ^ 0x71e5, config, wallHeight, chambers, home)
      : undefined;
    const arches = config.arches ? openArches(grid, seed ^ 0xa5c4, config.arches, relief) : undefined;
    if (relief) guaranteeDoors(grid, relief, seed ^ 0xd00d, arches);

    const plan = config.plan ? applyPlan(grid, seed ^ 0x9147, config.plan, pillars, cellSize) : undefined;
    if (plan) pillars = plan.pillars;

    // Last, so that everything else about the level is what it would have been anyway
    const restless = config.restless && !relief && !chambers
      ? loosenWalls(grid, seed ^ 0x4e57, config.restless, cellSize)
      : undefined;

    return { maze: grid, pillars, chambers, relief, arches, restless, start, plan };
  }, [seed, mapData, config, wallHeight]);

  const [playerPosition, setPlayerPosition] = useState(initialPosition);

  useEffect(() => {
    if (initialRotation) cameraRotationRef.current = initialRotation;
  }, [initialRotation]);

  const handleRotationChange = useCallback((rotation: Euler) => {
    cameraRotationRef.current = rotation;
  }, []);

  const saveState = useCallback(() => {
    const rotation = cameraRotationRef.current;
    const state = {
      seed,
      position: { x: playerPosition.x, y: playerPosition.y, z: playerPosition.z },
      rotation: { x: rotation.x, y: rotation.y, z: rotation.z },
    };
    const path = isMapMode
      ? `/map/${mapName}`
      : `/level/${level}/${seedProp}`;
    const url = `${window.location.origin}${path}?hash=${btoa(JSON.stringify(state))}`;
    window.location.href = url;
  }, [seed, playerPosition, level, seedProp, mapName, isMapMode]);

  const letThereBeLight = useCallback((factor: number = 1) => {
    setFlashlightIntensity(factor);
    return `Flashlight intensity set to ${factor}x`;
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "?" || (event.key === "/" && event.shiftKey)) {
        (window as any).pendingDetection = { x: 0, y: 0 };
      }
      if (event.code === "KeyF" && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) toggleFlashlight();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggleFlashlight]);

  const loadState = useCallback((hash?: string) => {
    try {
      const hashToLoad = hash || new URLSearchParams(window.location.search).get("hash") || "";
      if (!hashToLoad) return false;
      const state = JSON.parse(atob(hashToLoad));
      if (
        state.seed && typeof state.seed === "number" &&
        state.position &&
        typeof state.position.x === "number" &&
        typeof state.position.y === "number" &&
        typeof state.position.z === "number" &&
        state.rotation &&
        typeof state.rotation.x === "number" &&
        typeof state.rotation.y === "number" &&
        typeof state.rotation.z === "number"
      ) {
        setForceReload((prev) => prev + 1);
        return true;
      }
      setForceReload((prev) => prev + 1);
      return false;
    } catch {
      setForceReload((prev) => prev + 1);
      return false;
    }
  }, []);

  const doorList = useMemo(
    () =>
      stack
        ? listStackDoors(stack, seed)
        : listMazeDoors(
            maze, seed, cellSize, wallHeight,
            config.doorFrequency, config.halfHeightPartitions, config.halfHeightFrequency,
            mapData?.doors, plan?.rules ?? relief?.doors
          ),
    [stack, maze, seed, cellSize, wallHeight, config.doorFrequency, config.halfHeightPartitions, config.halfHeightFrequency, mapData, relief, plan]
  );

  const doorIdMap = useMemo(
    () => new Map(doorList.map(({ id, position: p }) => [`${p.x},${p.y},${p.z}`, id])),
    [doorList]
  );

  // Read again on the way back in: a page left through a door can be shown as it was
  const [visit, setVisit] = useState(0);
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (!e.persisted) return;
      takeLeft(); // They never got anywhere
      setVisit((n) => n + 1);
    };
    // They may have reset their seed since, here or in another tab
    const check = () => {
      if (document.visibilityState === "visible") wipeIfReset().then((wiped) => { if (wiped) setVisit((n) => n + 1); });
    };
    check();
    window.addEventListener("pageshow", onShow);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("pageshow", onShow);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  const { tally, origin } = useMemo(() => {
    void visit;
    // First, so that the stroke is there by the time they turn round
    countArrival(seed, doorList);
    const byWall = <T,>(marks: Record<string, T>) => {
      const walls = new Map(doorList.flatMap((d) => (marks[d.id] ? [[[...wallOf(d), d.storey ?? 0].join(), marks[d.id]] as const] : [])));
      return (axis: "x" | "z", line: number, along: number, storey = 0) => walls.get([axis, line, along, storey].join());
    };
    const counts = byWall(readTally(seed));
    return { tally: (...wall: Parameters<typeof counts>) => counts(...wall) ?? 0, origin: byWall(readOrigins(seed)) };
  }, [doorList, seed, visit]);

  const handleDoorCollision = useCallback(
    (doorPosition: { x: number; y: number; z: number }, wallNormalAngle: number, id?: string) => {
      const doorId = id ?? doorIdMap.get(`${doorPosition.x},${doorPosition.y},${doorPosition.z}`) ?? `door-unknown-${doorPosition.x}-${doorPosition.z}`;
      const context: DoorCollisionContext = {
        seed,
        playerPosition: { x: playerPosition.x, y: playerPosition.y, z: playerPosition.z },
        cameraRotationY: cameraRotationRef.current.y,
        doorId,
      };
      countDeparture(seed, doorId);
      apiDoorCollision(doorPosition, wallNormalAngle, context);
    },
    [seed, playerPosition, doorIdMap]
  );

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen();
      setIsFullscreen(false);
    }
  }, []);

  const dark = useMemo(
    () => darkness(seed ^ 0xda4c, config.darkness ?? 0, maze.length, maze[0].length),
    [seed, config.darkness, maze]
  );

  // One placement drives the drawn fixtures, the light bake and the proximity
  // tracking behind the post effects.
  const lightFixtures = useMemo(
    () =>
      stack ? stackFixtures(stack) : config.lightStyle === "porch" ? placePorchLights(
        doorList, seed, config.flickerFrequency, config.deadLightFrequency
      ) : placeLights(
        maze,
        cellSize,
        wallHeight,
        seed,
        config.lightStyle ?? "ceiling-pendant",
        config.lightSpacing,
        mapData?.lights,
        config.lightGrid,
        config.flickerFrequency,
        config.deadLightFrequency
      ).filter((f) => !chambers?.unlit.has(`${f.cell.x},${f.cell.z}`) && !plan?.unlit.has(`${f.cell.x},${f.cell.z}`))
        .map((f): LightFixture => {
          const { x, z } = f.cell;
          const state = dark(x, z) ? "dead" : f.state;
          const raised = (plan?.ceilings.get(`${x},${z}`) ?? wallHeight) - wallHeight;
          if (!relief) return { ...f, state, position: { ...f.position, y: f.position.y + (f.kind === "wall-sconce" ? 0 : raised) } };
          // They were hung from an ordinary ceiling over an ordinary floor
          const k = x * maze[0].length + z;
          const hung = f.kind !== "wall-sconce" && f.kind !== "floor-lamp" && f.kind !== "corner-spot";
          const y = f.position.y + (hung ? relief.ceilings[k] - wallHeight : relief.floors[k]);
          return { ...f, state, position: { ...f.position, y } };
        })
        .filter((f) => !relief?.tunnels[f.cell.x * maze[0].length + f.cell.z]),
    [
      stack, maze, cellSize, wallHeight, seed, config.lightStyle, config.lightSpacing, config.lightGrid,
      config.flickerFrequency, config.deadLightFrequency, mapData, chambers, relief, dark, doorList, plan,
    ]
  );

  const layout = useMemo(
    () => {
      if (stack) return Object.assign(buildStackLayout(stack, config.layers?.woodColor), { tally, origin });
      const layout = buildMazeLayout(maze, cellSize, wallHeight, seed, config, pillars, mapData?.doors, plan?.ceilings ?? chambers?.ceilings, arches, relief, plan);
      if (config.pools && start) layout.water = makePools(layout, seed ^ 0x9001, config.pools, chambers?.rooms ?? [], start, dark);
      if (config.slides && chambers) layout.slides = makeSlides(layout, seed ^ 0x51de, config.slides, chambers.rooms);
      layout.tally = tally;
      layout.origin = origin;
      layout.restless = restless;
      if (config.bend && !relief && !config.slides) layout.bend = new Bend(seed ^ 0xbe4d, config.bend, cellSize);
      if (config.props) layout.props = placeProps(layout, seed ^ 0x9209, config, start, plan);
      if (config.train) layout.pit = (x, z) => z === config.train!.line - 1 && plan?.region(x, z) !== "#";
      if (config.elevator) {
        // The car brings its own walls
        const { cars } = config.elevator;
        const { hidden } = layout;
        layout.hidden = (x, z) => cars.some((c) => c[0] === x && c[1] === z) || !!hidden?.(x, z);
      }
      layout.stoop = config.stoop;
      layout.sway = config.sway;
      layout.live = makeLive(layout, config, seed);
      return layout;
    },
    [stack, maze, cellSize, wallHeight, seed, config, pillars, mapData, chambers, relief, arches, restless, start, dark, plan, tally, origin]
  );

  const flashlight = useMemo(
    () => ({ intensity: flashlightIntensity, layout, bounceColor: config.wallColor, spill: config.flashlightSpill ?? 0, toggle: toggleFlashlight }),
    [flashlightIntensity, layout, config.wallColor, config.flashlightSpill, toggleFlashlight]
  );

  const lightPositions = useMemo(
    () =>
      lightFixtures.filter((f) => f.state !== "dead").map(({ position: p }) => {
        // The player's position is on the plan where a level bends, and in the world where it's stacked
        if (!stack) return p;
        const [x, z] = stack.warp.point(p.x, p.z);
        return { x, y: p.y, z };
      }),
    [lightFixtures, stack]
  );

  // Exponential proximity to nearest light. Recomputed in the per-frame
  // position callback: the controller mutates a single Vector3 in place, so
  // the state reference never changes and any render-time memo keyed on it
  // would go stale after the first frame.
  const proximityRef = useRef(0);
  const handlePositionChange = useCallback(
    (position: Vector3) => {
      setPlayerPosition(position);
      let minDistSq = Infinity;
      for (const lp of lightPositions) {
        const dx = position.x - lp.x;
        const dy = position.y - lp.y;
        const dz = position.z - lp.z;
        const dSq = dx * dx + dy * dy + dz * dz;
        if (dSq < minDistSq) minDistSq = dSq;
      }
      proximityRef.current =
        lightPositions.length > 0 ? Math.exp(-Math.sqrt(minDistSq) * 0.18) : 0;
    },
    [lightPositions]
  );

  const printMazeASCII = useCallback(
    (maze: MazeCell[][]) => {
      if (stack) {
        const { x, y, z } = playerPosition;
        console.log(printStorey(stack, x, y, z, cameraRotationRef.current.y));
        return "This floor printed to console! (^v<> = you, # = doors, = and ! = railings, XX = nothing there, /> = the way up)";
      }

      let output = "";
      const playerMazeX = Math.floor(playerPosition.x / cellSize);
      const playerMazeZ = Math.floor(playerPosition.z / cellSize);

      const random = makeSeededRandom(seed);
      const doorMap = new Set<string>();
      maze.forEach((row, x) => {
        row.forEach((cell, z) => {
          if (cell.walls.north) {
            if (random() < config.doorFrequency) doorMap.add(`${x},${z},north`);
          }
          if (cell.walls.south) {
            if (random() < config.doorFrequency) doorMap.add(`${x},${z},south`);
          }
          if (cell.walls.east) {
            if (random() < config.doorFrequency) doorMap.add(`${x},${z},east`);
          }
          if (cell.walls.west) {
            if (random() < config.doorFrequency) doorMap.add(`${x},${z},west`);
          }
        });
      });

      const lightMap = new Set<string>();
      for (const f of lightFixtures) {
        lightMap.add(`${f.cell.x},${f.cell.z}`);
      }

      output += "+";
      for (let x = 0; x < maze.length; x++) {
        const hasDoor = doorMap.has(`${x},0,north`) || doorMap.has(`${x},-1,south`);
        output += hasDoor ? "##" : "--";
        output += "+";
      }
      output += "\n";

      for (let z = 0; z < maze[0].length; z++) {
        let rowLine = "";
        let bottomLine = "+";

        for (let x = 0; x < maze.length; x++) {
          const cell = maze[x][z];

          if (cell.walls.west || x === 0) {
            const hasDoor =
              doorMap.has(`${x},${z},west`) ||
              (x > 0 && doorMap.has(`${x - 1},${z},east`));
            rowLine += hasDoor ? "#" : "|";
          } else {
            rowLine += " ";
          }

          if (x === playerMazeX && z === playerMazeZ) {
            const yRotation = cameraRotationRef.current.y;
            const norm = ((yRotation % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
            let arrow;
            if (norm < Math.PI / 4 || norm >= (7 * Math.PI) / 4) arrow = "^";
            else if (norm < (3 * Math.PI) / 4) arrow = "<";
            else if (norm < (5 * Math.PI) / 4) arrow = "v";
            else arrow = ">";
            rowLine += " " + "\x1b[91m" + arrow + "\x1b[0m";
          } else if (lightMap.has(`${x},${z}`)) {
            rowLine += " .";
          } else {
            rowLine += "  ";
          }

          if (x === maze.length - 1) {
            rowLine += cell.walls.east
              ? (doorMap.has(`${x},${z},east`) ? "#" : "|")
              : " ";
          }

          if (cell.walls.south || z === maze[0].length - 1) {
            const hasDoor =
              doorMap.has(`${x},${z},south`) ||
              (z < maze[0].length - 1 && doorMap.has(`${x},${z + 1},north`));
            bottomLine += hasDoor ? "##" : "--";
          } else {
            bottomLine += "  ";
          }
          bottomLine += "+";
        }

        output += rowLine + "\n";
        output += bottomLine + "\n";
      }

      console.log(output);
      return "Maze printed to console! (^v<> = your position & direction, # = doors, . = lights)";
    },
    [stack, playerPosition, cellSize, seed, config.doorFrequency, lightFixtures]
  );

  const letMeOutOfHere = useCallback(() => {
    const result = doorList.map((d) => ({
      game_door_id: d.id,
      label: `${d.direction} wall, cell (${d.cell.x}, ${d.cell.z})`,
      dest_url: d.dest_url,
      ...(config.doorNumbers && !stack ? { number: numberOf(seed, d) } : {}),
    }));
    console.table(result);
    return result;
  }, [doorList, config.doorNumbers, seed, stack]);

  useEffect(() => {
    (window as any).secretToEverybody = () => printMazeASCII(maze);
    (window as any).saveState = saveState;
    (window as any).loadState = loadState;
    (window as any).letThereBeLight = letThereBeLight;
    (window as any).letMeOutOfHere = letMeOutOfHere;
    return () => {
      delete (window as any).secretToEverybody;
      delete (window as any).saveState;
      delete (window as any).loadState;
      delete (window as any).letThereBeLight;
      delete (window as any).letMeOutOfHere;
    };
  }, [maze, printMazeASCII, saveState, loadState, letThereBeLight, letMeOutOfHere]);

  return (
    <div
      style={{
        width: "100vw",
        height: "100vh",
        margin: 0,
        padding: 0,
        position: "relative",
        background: "#000",
      }}
    >
      <Canvas
        shadows
        dpr={[1, 2]}
        camera={{
          position: [initialPosition.x, initialPosition.y, initialPosition.z],
          fov: 75,
          near: 0.05,
          far: 200,
        }}
        gl={{
          antialias: true,
          powerPreference: "high-performance",
          // Only used in a headset; on desktop PostEffects tone-maps instead.
          toneMapping: ACESFilmicToneMapping,
          toneMappingExposure: config.exposure ?? 1,
        }}
        style={{ width: "100%", height: "100%" }}
      >
        <color attach="background" args={["#000000"]} />
        <FlashlightContext.Provider value={flashlight}>
          <XR store={xrStore}>
            <IfInSessionMode deny={DESKTOP_ONLY}>
              <PostEffects
                look={config.shader}
                proximityRef={proximityRef}
                options={config.shaderOptions}
                exposure={config.exposure}
                bloom={config.bloom}
              />
              {(flashlightUsed.current || hasDarkCorners) && <Flashlight />}
            </IfInSessionMode>
            {config.fog && (
              <fogExp2 attach="fog" args={[config.fog.color, config.fog.density]} />
            )}
            {/* Lights the VR hands and controllers; the maze brings its own. */}
            <ambientLight intensity={0.5 + config.ambientLight} />
            <Maze3D layout={layout} fixtures={lightFixtures} seed={seed} config={config} />
            <FirstPersonController
              maze={maze}
              cellSize={cellSize}
              pillars={pillars}
              doors={layout.doors}
              stack={layout.stack}
              layout={layout}
              position={playerPosition}
              initialRotation={initialRotation}
              onPositionChange={handlePositionChange}
              onRotationChange={handleRotationChange}
              onDoorCollision={handleDoorCollision}
            />
          </XR>
        </FlashlightContext.Provider>
      </Canvas>

      <div
        style={{
          position: "absolute",
          top: "20px",
          left: "20px",
          color: config.ink ? "#2a2c36" : "white",
          fontFamily: "Arial, sans-serif",
          fontSize: "14px",
          zIndex: 100,
          textShadow: config.ink ? "none" : "0 1px 4px rgba(0, 0, 0, 0.8)",
          opacity: isPlaying ? 0 : 0.85,
          transition: "opacity 0.6s",
        }}
      >
        <div>Use WASD or arrow keys to move</div>
        <div>Click to enable mouse look</div>
        <div>F switches the flashlight{hasDarkCorners ? ". Some corners have no light" : ""}</div>
        {vrSupported && (
          <div>Left stick moves, right stick turns, flashlight in your right hand, trigger switches it</div>
        )}
        <button
          onClick={toggleFullscreen}
          style={{
            marginTop: "10px",
            padding: "8px 16px",
            backgroundColor: "#333",
            color: "white",
            border: "1px solid #555",
            borderRadius: "4px",
            cursor: "pointer",
          }}
        >
          {isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
        </button>
        {vrSupported && (
          <button
            onClick={() => xrStore.enterVR()}
            style={{
              marginTop: "10px",
              marginLeft: "10px",
              padding: "8px 16px",
              backgroundColor: "#333",
              color: "white",
              border: "1px solid #555",
              borderRadius: "4px",
              cursor: "pointer",
            }}
          >
            Enter VR
          </button>
        )}
      </div>
    </div>
  );
}
