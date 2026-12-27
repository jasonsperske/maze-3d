import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { flashlightUniforms } from "../render/flashlightState";
import { raycastMaze } from "../render/mazeLayout";
import { useFlashlight } from "../hooks/useFlashlight";

const BEAM_COLOR = "#fff1dc";
const BASE_ANGLE = Math.PI / 6;

/** Reflector pattern: hot centre, soft rings and a slightly ragged spill edge. */
function makeCookie(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x + 0.5) / size - 0.5;
      const dy = (y + 0.5) / size - 0.5;
      const angle = Math.atan2(dy, dx);
      const r = Math.hypot(dx * 1.03, dy) * 2 * (1 + 0.012 * Math.sin(angle * 5 + 1) + 0.008 * Math.sin(angle * 11));
      const core = Math.exp(-r * r * 26);
      const mid = Math.exp(-r * r * 5);
      const rings = 0.02 * Math.sin(r * 46) * Math.exp(-Math.pow((r - 0.45) * 3.2, 2));
      const edge = 1 - THREE.MathUtils.smoothstep(r, 0.78, 0.98);
      const rim = 0.045 * Math.exp(-Math.pow((r - 0.8) * 16, 2));
      const v = (core * 0.5 + mid * 0.32 + 0.11 + rings + rim) * edge;
      const i = (y * size + x) * 4;
      // Lens fringe: the spill cools slightly towards the rim
      image.data[i] = 255 * Math.pow(Math.max(0, v), 1 / 2.2);
      image.data[i + 1] = 255 * Math.pow(Math.max(0, v * (0.98 + 0.03 * r)), 1 / 2.2);
      image.data[i + 2] = 255 * Math.pow(Math.max(0, v * (0.93 + 0.14 * r)), 1 / 2.2);
      image.data[i + 3] = 255;
    }
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

interface FlashlightBeamProps {
  /** Write the beam's world position and unit direction for this frame. */
  aim: (position: THREE.Vector3, direction: THREE.Vector3, delta: number) => void;
  shadowSize?: number;
}

/**
 * One shadow-casting spotlight with a reflector cookie, plus a dim point light
 * where the beam lands standing in for the light that bounces back off the wall.
 */
export function FlashlightBeam({ aim, shadowSize = 1024 }: FlashlightBeamProps) {
  const { intensity, layout, bounceColor, spill } = useFlashlight();
  const cookie = useMemo(makeCookie, []);
  useEffect(() => () => cookie.dispose(), [cookie]);
  const spot = useRef<THREE.SpotLight>(null);
  const scatter = useRef<THREE.PointLight>(null);
  const bounce = useRef<THREE.PointLight>(null);
  const target = useMemo(() => new THREE.Object3D(), []);
  const scratch = useRef({ position: new THREE.Vector3(), direction: new THREE.Vector3() });

  const angle = BASE_ANGLE * Math.max(0.2, Math.min(2, intensity));

  useEffect(() => {
    flashlightUniforms.uBeam.value.set(280 * intensity, Math.cos(angle));
    return () => {
      flashlightUniforms.uBeam.value.x = 0;
    };
  }, [intensity, angle]);

  useFrame((_, delta) => {
    const { position, direction } = scratch.current;
    aim(position, direction, delta);
    if (!spot.current || !bounce.current) return;
    // Switched off, the light stays in the scene so that switching it on again
    // doesn't recompile every material, but its shadows aren't worth drawing.
    spot.current.shadow.autoUpdate = intensity > 0;
    spot.current.position.copy(position);
    scatter.current?.position.copy(position);
    target.position.copy(position).addScaledVector(direction, 10);
    target.updateMatrixWorld();
    flashlightUniforms.uBeamPosition.value.copy(position);
    flashlightUniforms.uBeamDirection.value.copy(direction);

    const { bend } = layout;
    const [px, pz] = bend ? bend.plan(position.x, position.z) : [position.x, position.z];
    const [dx, dz] = bend ? bend.unbend(px, pz, direction.x, direction.z) : [direction.x, direction.z];
    const hit = raycastMaze(layout, px, position.y, pz, dx, direction.y, dz, 14);
    // Hang the bounce a little way back from the surface it came off
    bounce.current.position.copy(position).addScaledVector(direction, Math.max(0.1, hit - Math.min(0.7, hit * 0.4)));
    // Skimming a floor would leave it hovering there as a visible glint
    if (spill > 0) bounce.current.position.y = Math.max(bounce.current.position.y, 0.9);
    bounce.current.intensity = (8 * intensity) / (1 + hit * hit * 0.12);
  });

  return (
    <>
      <primitive object={target} />
      <spotLight
        ref={spot}
        target={target}
        map={cookie}
        color={BEAM_COLOR}
        intensity={280 * intensity}
        angle={angle}
        penumbra={0.25}
        distance={34}
        decay={2}
        castShadow
        shadow-mapSize-width={shadowSize}
        shadow-mapSize-height={shadowSize}
        shadow-camera-near={0.12}
        shadow-bias={-0.0006}
        shadow-normalBias={0.02}
      />
      {/* Unshadowed, but it sits at the eye: anything it lights wrongly is out of sight */}
      {spill > 0 && <pointLight ref={scatter} color={BEAM_COLOR} intensity={spill * intensity} distance={16} decay={1.5} />}
      <pointLight ref={bounce} color={bounceColor} distance={7} decay={2} />
    </>
  );
}
