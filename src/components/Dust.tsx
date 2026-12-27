import { useEffect, useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";
import { type MazeLayout } from "../render/mazeLayout";
import { ATLAS_GLSL } from "../render/lightmapAtlas";
import { LIGHT_GLSL, type WorldUniforms } from "../render/mazeMaterial";
import { STACK_DEFINES } from "../render/stackLayout";
import { flashlightUniforms } from "../render/flashlightState";

const COUNT = 420;
const RADIUS = 5;

const vertexShader = /* glsl */ `
  uniform float uTime;
  uniform float uPixels;
  ${ATLAS_GLSL}
  uniform vec3 uBeamPosition;
  uniform vec3 uBeamDirection;
  uniform vec2 uBeam; // intensity, cos(outer angle)
  uniform vec3 uEye;
  uniform mat2 uUnbend;
  attribute vec3 seed;
  varying vec3 vColor;
  ${LIGHT_GLSL}

  void main() {
    // A box of motes that wraps around the viewer, so it never runs out
    vec3 box = vec3(${RADIUS.toFixed(1)} * 2.0, min(uGrid.w, 4.0), ${RADIUS.toFixed(1)} * 2.0);
    vec3 drift = vec3(sin(uTime * 0.13 + seed.y * 40.0), -uTime * (0.012 + seed.x * 0.015), cos(uTime * 0.11 + seed.x * 40.0));
    vec3 p = seed * box + drift * vec3(0.35, 1.0, 0.35);
    #if defined(HAS_STOREYS) || defined(HAS_RELIEF)
      // As much above the eye as below it, wherever that is
      #ifdef HAS_STOREYS
        box.y = uGrid.w;
      #endif
      p.y = mod(p.y - cameraPosition.y, box.y) - box.y * 0.5 + cameraPosition.y;
    #else
      p.y = mod(p.y, box.y);
    #endif
    p.xz = mod(p.xz - cameraPosition.xz, box.xz) - box.xz * 0.5 + cameraPosition.xz;

    vec3 toCamera = cameraPosition - p;
    float dist = length(toCamera);
    #ifdef HAS_STOREYS
      vec2 lightAt = lmAddress(toPlan(p), vec3(0.0, 1.0, 0.0));
    #else
      #ifdef HAS_BEND
        vec2 onPlan = uUnbend * (p.xz - cameraPosition.xz) + uEye.xz;
      #else
        vec2 onPlan = p.xz;
      #endif
      vec2 lightAt = onPlan * uAtlas.x / uAtlasSize;
    #endif
    vec3 light = bakedLight(lightAt) * 0.10;

    vec3 fromBeam = p - uBeamPosition;
    float d = max(length(fromBeam), 0.25);
    float cone = smoothstep(uBeam.y, mix(uBeam.y, 1.0, 0.45), dot(fromBeam / d, uBeamDirection));
    light += vec3(1.0, 0.93, 0.82) * (uBeam.x * cone / (d * d)) * 0.011;

    // Motes twinkle as they tumble, and fade in rather than popping at the edge
    float twinkle = 0.55 + 0.45 * sin(uTime * (0.6 + seed.z) + seed.x * 90.0);
    vColor = min(light, vec3(1.6)) * twinkle * smoothstep(${RADIUS.toFixed(1)}, ${(RADIUS * 0.5).toFixed(1)}, dist) * smoothstep(0.25, 0.8, dist);

    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
    gl_PointSize = clamp((0.0035 + 0.0045 * seed.z * seed.z) * uPixels / gl_Position.w, 1.0, 7.0);
  }
`;

const fragmentShader = /* glsl */ `
  varying vec3 vColor;
  void main() {
    float r = length(gl_PointCoord - 0.5);
    gl_FragColor = vec4(vColor * smoothstep(0.5, 0.1, r), 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Dust hanging in the air, visible only where there is light to catch it. */
export function Dust({ layout, uniforms }: { layout: MazeLayout; uniforms: WorldUniforms }) {
  const points = useMemo(() => {
    const seeds = new Float32Array(COUNT * 3);
    for (let i = 0; i < COUNT; i++) {
      // R3 low-discrepancy sequence: even coverage without clumps
      seeds[i * 3] = (0.5 + i * 0.8191725134) % 1;
      seeds[i * 3 + 1] = (0.5 + i * 0.6710436067) % 1;
      seeds[i * 3 + 2] = (0.5 + i * 0.5497004779) % 1;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("seed", new THREE.BufferAttribute(seeds, 3));
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader,
      defines: layout.stack ? { ...STACK_DEFINES } : { ...(layout.relief && { HAS_RELIEF: "" }), ...(layout.bend && { HAS_BEND: "" }) },
      uniforms: { ...uniforms, ...flashlightUniforms, uTime: { value: 0 }, uPixels: { value: 1000 } },
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
    });
    const p = new THREE.Points(geometry, material);
    p.frustumCulled = false;
    return p;
  }, [layout, uniforms]);

  useEffect(
    () => () => {
      points.geometry.dispose();
      (points.material as THREE.Material).dispose();
    },
    [points]
  );

  useFrame(({ size, camera, viewport }, delta) => {
    const { uniforms: u } = points.material as THREE.ShaderMaterial;
    u.uTime.value += delta;
    u.uPixels.value = (size.height * viewport.dpr * camera.projectionMatrix.elements[5]) / 2;
  });

  return <primitive object={points} dispose={null} />;
}
