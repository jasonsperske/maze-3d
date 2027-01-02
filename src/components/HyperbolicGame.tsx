import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas } from "@react-three/fiber";
import { IfInSessionMode, XR } from "@react-three/xr";
import { ACESFilmicToneMapping } from "three";
import { apiDoorCollision } from "../handlers/apiDoorCollision";
import { useDoorMarks } from "../hooks/useDoorMarks";
import { useHeadset } from "../hooks/useHeadset";
import { PostEffects } from "../shaders/PostEffects";
import { type LevelConfig } from "../types/LevelConfig";
import { countDeparture } from "../utils/doorTally";
import { fromState, generateHoneycomb, listHoneycombDoors, NAMES, toState, Walker, type HoneycombDoor } from "../utils/honeycomb";
import { seedFromString } from "../utils/seededRandom";
import { DoorHandle, DoorPrompt } from "./DoorHandle";
import { HyperbolicController, HyperbolicHand } from "./HyperbolicHand";
import { HyperbolicWorld } from "./HyperbolicWorld";
import { Instructions } from "./Instructions";

const DESKTOP_ONLY = ["immersive-vr", "immersive-ar", "inline"] as const;

interface HyperbolicGameProps {
  config: LevelConfig;
  seed: string;
}

/** What the address says about where to be, if it says anything. */
function readState() {
  try {
    const { seed, position: p, rotation: r } = JSON.parse(atob(new URLSearchParams(window.location.search).get("hash") ?? ""));
    if (seed && [seed, p.x, p.y, p.z, r.x, r.y, r.z].every((n) => typeof n === "number")) return { seed: seed as number, position: p, rotation: r };
  } catch {
    // Then at the start
  }
  return null;
}

/** MazeGame, for a level that isn't in ordinary space. */
export function HyperbolicGame({ config, seed: seedName }: HyperbolicGameProps) {
  const [visit, setVisit] = useState(0);
  const { seed, comb, player, pitch } = useMemo(() => {
    void visit;
    const state = readState();
    const seed = state?.seed ?? seedFromString(seedName);
    const comb = generateHoneycomb(seed, config.hyperbolic!);
    const found = state && fromState(comb, state.position, state.rotation);
    return { seed, comb, player: new Walker(comb, found ? found.standing : comb.start), pitch: { current: found ? found.pitch : 0 } };
  }, [config, seedName, visit]);

  const doorList = useMemo(() => listHoneycombDoors(comb, seed), [comb, seed]);
  const marks = useDoorMarks(seed, doorList);
  const { xrStore, vrSupported } = useHeadset(HyperbolicController, HyperbolicHand);

  const [torch, setTorch] = useState(config.flashlight ?? 0);
  const toggle = useCallback(() => setTorch((t) => (t > 0 ? 0 : config.flashlight || 1)), [config.flashlight]);
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code === "KeyF" && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) toggle();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [toggle]);

  // They don't come round still holding it up
  const handleCaught = useCallback(() => setTorch(0), []);

  const handleDoor = useCallback((door: HoneycombDoor) => {
    const { position, rotation } = toState(comb, player);
    countDeparture(seed, door.id);
    apiDoorCollision({ x: door.cell, y: door.face, z: 0 }, 0, { seed, playerPosition: position, cameraRotationY: rotation.y, doorId: door.id });
  }, [comb, player, seed]);

  useEffect(() => {
    const helpers = {
      letMeOutOfHere: () => {
        const result = doorList.map(({ id, ...rest }) => ({ game_door_id: id, ...rest }));
        console.table(result);
        return result;
      },
      saveState: () => {
        const hash = btoa(JSON.stringify({ seed, ...toState(comb, player, pitch.current) }));
        window.location.href = `${window.location.origin}${window.location.pathname}?hash=${hash}`;
      },
      loadState: () => {
        setVisit((n) => n + 1);
        return readState() !== null;
      },
      letThereBeLight: (factor = 1) => {
        setTorch(factor);
        return `Flashlight intensity set to ${factor}x`;
      },
      secretToEverybody: () => {
        const cell = comb.cells[player.cell];
        const around = cell.solid.map((solid, f) => `${NAMES[f]}: ${cell.door[f] ? "door" : solid ? "wall" : `cube ${cell.next[f]!.cell}`}`);
        console.log(`Cube ${player.cell} of ${comb.cells.length}, standing on its ${NAMES[player.face]} face.\n${around.join("\n")}`);
        return "It doesn't fit on a page.";
      },
    };
    Object.assign(window, helpers);
    return () => Object.keys(helpers).forEach((name) => Reflect.deleteProperty(window, name));
  }, [comb, doorList, pitch, player, seed]);

  const proximity = useRef(0.5);
  return (
    <div style={{ width: "100vw", height: "100vh", margin: 0, padding: 0, position: "relative", background: "#000" }}>
      <Canvas
        dpr={[1, 2]}
        // Everything there is comes within a few metres, once it's flat enough to draw
        camera={{ position: [0, 0, 0], fov: 75, near: 0.05, far: 200 }}
        gl={{ antialias: true, powerPreference: "high-performance", toneMapping: ACESFilmicToneMapping, toneMappingExposure: config.exposure ?? 1 }}
        style={{ width: "100%", height: "100%" }}
      >
        <color attach="background" args={[config.fog?.color ?? "#000000"]} />
        <XR store={xrStore}>
          <IfInSessionMode deny={DESKTOP_ONLY}>
            <PostEffects look={config.shader} proximityRef={proximity} options={config.shaderOptions} exposure={config.exposure} bloom={config.bloom} />
          </IfInSessionMode>
          <ambientLight intensity={1.5} />
          <DoorHandle toggle={toggle} />
          <HyperbolicWorld comb={comb} player={player} pitch={pitch} seed={seed} config={config} marks={marks} torch={torch} onDoor={handleDoor} onCaught={handleCaught} />
        </XR>
      </Canvas>
      <DoorPrompt />
      <Instructions xrStore={vrSupported ? xrStore : undefined} />
    </div>
  );
}
