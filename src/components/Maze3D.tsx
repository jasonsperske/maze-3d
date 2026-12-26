import { useEffect, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { type LevelConfig } from "../types/LevelConfig";
import { type LightFixture } from "../utils/lightPlacement";
import { type MazeLayout } from "../render/mazeLayout";
import { MazeWorld } from "../render/mazeWorld";
import { Dust } from "./Dust";

interface Maze3DProps {
  layout: MazeLayout;
  fixtures: LightFixture[];
  seed: number;
  config: LevelConfig;
}

/** The maze itself: walls, doors, fixtures and their baked light. */
export function Maze3D({ layout, fixtures, seed, config }: Maze3DProps) {
  const gl = useThree((s) => s.gl);
  const [world, setWorld] = useState<MazeWorld | null>(null);

  useEffect(() => {
    let cancelled = false;
    let created: MazeWorld | null = null;
    MazeWorld.load(gl, layout, fixtures, config, seed).then((w) => {
      if (cancelled) {
        w.dispose();
        return;
      }
      created = w;
      setWorld(w);
    });
    return () => {
      cancelled = true;
      setWorld(null);
      created?.dispose();
    };
  }, [gl, layout, fixtures, config, seed]);

  useFrame((state, delta) => world?.update(state.gl, state.scene, state.camera, delta));

  if (!world) return null;
  return (
    <>
      <primitive object={world.group} dispose={null} />
      {/* Not on paper, and not where it would go on glowing after the bell */}
      {!config.ink && !config.bell && <Dust layout={layout} uniforms={world.uniforms} />}
    </>
  );
}
