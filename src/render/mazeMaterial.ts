import * as THREE from "three";
import { type LightFixture } from "../utils/lightPlacement";
import { ATLAS_GLSL, TRACE_GLSL, type LightmapAtlas } from "./lightmapAtlas";
import { emitterPosition, fixtureColor, flickerChannel, panelOf } from "./fixtures";
import { stackVector } from "./lightmapBaker";
import { STACK_DEFINES, planLookup } from "./stackLayout";
import { LAMPS, WATER_DROP } from "../utils/pools";
import { type MazeLayout } from "./mazeLayout";
import { flashlightUniforms } from "./flashlightState";
import { CAUSTIC_GLSL, WATER_GLSL } from "./water";

/** Uniforms shared by every material in the maze (and the dust). */
export interface WorldUniforms {
  [name: string]: THREE.IUniform;
  uLight0: THREE.IUniform<THREE.Texture | null>;
  uLight1: THREE.IUniform<THREE.Texture | null>;
  uFlick: THREE.IUniform<THREE.Vector2>;
  uFade: THREE.IUniform<number>;
}

export function makeWorldUniforms(
  layout: MazeLayout,
  atlas: LightmapAtlas,
  light: THREE.WebGLRenderTarget,
  walls: THREE.Texture,
  cells: THREE.Texture | null,
  fixtures: LightFixture[],
  options: { haze: number }
): WorldUniforms {
  return {
    uLight0: { value: light.textures[0] },
    uLight1: { value: light.textures[1] },
    uFlick: { value: new THREE.Vector2(1, 1) },
    uFlickColor: { value: normalisedLuma(fixtureColor(fixtures[0]?.kind ?? "ceiling-pendant")) },
    uFade: { value: 0 },
    uHaze: { value: options.haze },
    uGrid: { value: new THREE.Vector4(layout.nx, layout.nz, layout.cellSize, layout.maxHeight) },
    uAtlas: { value: new THREE.Vector4(atlas.density, atlas.stripWidth, atlas.stripRows, atlas.stripTop) },
    uAtlasSize: { value: new THREE.Vector2(atlas.width, atlas.height) },
    uWalls: { value: walls },
    uCells: { value: cells },
    uPillarHalf: { value: (layout.pillars[0]?.size ?? 0) / 2 },
    uMacro: { value: makeMacroNoise() },
    uTime: { value: 0 },
    uEye: { value: new THREE.Vector3() },
    uUnbend: { value: new THREE.Matrix2() },
    uStack: { value: stackVector(layout, atlas) },
    ...planLookup(layout),
  };
}

function normalisedLuma(c: THREE.Color): THREE.Color {
  return c.multiplyScalar(1 / (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b));
}

/** Small tiling noise, stretched over many metres to hide texture repeats. */
function makeMacroNoise(): THREE.DataTexture {
  const size = 64;
  const data = new Uint8Array(size * size * 4);
  const lattice = (n: number, x: number, y: number, c: number) => {
    const s = Math.sin(((x % n) + n) % n * 127.1 + (((y % n) + n) % n) * 311.7 + n * 13.7 + c * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      for (let c = 0; c < 4; c++) {
        let v = 0;
        for (const [n, a] of [[4, 0.55], [8, 0.3], [16, 0.15]]) {
          const fx = (x / size) * n;
          const fy = (y / size) * n;
          const [ix, iy] = [Math.floor(fx), Math.floor(fy)];
          const sx = THREE.MathUtils.smoothstep(fx - ix, 0, 1);
          const sy = THREE.MathUtils.smoothstep(fy - iy, 0, 1);
          const top = THREE.MathUtils.lerp(lattice(n, ix, iy, c), lattice(n, ix + 1, iy, c), sx);
          const bottom = THREE.MathUtils.lerp(lattice(n, ix, iy + 1, c), lattice(n, ix + 1, iy + 1, c), sx);
          v += THREE.MathUtils.lerp(top, bottom, sy) * a;
        }
        data[(y * size + x) * 4 + c] = v * 255;
      }
    }
  }
  const tex = new THREE.DataTexture(data, size, size);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** One texel pair per cell describing its glowing fixture, for floor reflections. */
export function makeFixtureTexture(layout: MazeLayout, fixtures: LightFixture[]): THREE.DataTexture {
  const { nx, nz, cellSize } = layout;
  const data = new Float32Array(nx * nz * 2 * 4);
  for (const f of fixtures) {
    if (f.state === "dead" || f.kind === "floor-lamp") continue;
    const p = emitterPosition(f, layout.ceilingAt(f.cell.x, f.cell.z));
    const panel = panelOf(f, cellSize);
    const [sx, sz] = panel ?? [0.18, 0.18];
    const strength = panel ? 4.5 : 9;
    data.set([p.x, p.y, p.z, strength], (f.cell.z * nx + f.cell.x) * 4);
    data.set([sx / 2, sz / 2, flickerChannel(f), 0], ((nz + f.cell.z) * nx + f.cell.x) * 4);
  }
  const tex = new THREE.DataTexture(data, nx, nz * 2, THREE.RGBAFormat, THREE.FloatType);
  tex.needsUpdate = true;
  return tex;
}

export const LIGHT_GLSL = /* glsl */ `
  uniform sampler2D uLight0;
  uniform sampler2D uLight1;
  uniform vec2 uFlick;
  uniform vec3 uFlickColor;
  uniform float uFade;
  #ifdef HAS_BELL
    uniform sampler2D uBell;
    // How much of a cell's light is on
    float lightsOn(vec2 xz) { return texture2D(uBell, xz / (uGrid.xy * uGrid.z)).r; }
  #endif

  vec3 bakedLight(vec2 uv) {
    vec4 a = textureLod(uLight0, uv, 0.0);
    float b = textureLod(uLight1, uv, 0.0).a;
    return (a.rgb + uFlickColor * (a.a * uFlick.x + b * uFlick.y)) * uFade;
  }
`;

const FRAGMENT_PARS = /* glsl */ `
  // On a level that bends, everything is looked up by where it is on the plan
  #ifdef HAS_BEND
    uniform vec3 uEye;
    uniform mat2 uUnbend;
    #define EYE uEye
  #else
    #define EYE cameraPosition
  #endif
  varying vec2 vLightUv;
  varying vec3 vWorldPos;
  uniform float uHaze;
  uniform sampler2D uMacro;
  #ifdef MAZE_PROPS
    varying vec4 vPbr;
  #endif
  #ifdef MAZE_FLOW
    varying vec2 vFlow;
  #endif
  ${ATLAS_GLSL}
  ${LIGHT_GLSL}

  #ifdef HAS_WATER
    ${CAUSTIC_GLSL}
  #endif

  float ditherNoise(vec2 p) {
    return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
  }

  #ifdef MAZE_REFLECT
    ${TRACE_GLSL}
    uniform highp sampler2D uFixtures;
    uniform sampler2D uWallMap;
    uniform sampler2D uCeilingMap;
    uniform vec3 uWallColor;
    uniform vec3 uCeilingColor;
    uniform vec2 uReflectTiles;
    #ifdef HAS_BEAM
      uniform vec2 uBeam;
      uniform vec3 uBeamPosition;
      uniform vec3 uBeamDirection;
      uniform float uSpill;
      // The flashlight, near enough: no shadows and no pattern
      float torch(vec3 p, vec3 n) {
        #ifdef HAS_BEND
          vec2 held = uUnbend * (uBeamPosition.xz - cameraPosition.xz) + uEye.xz;
          vec3 to = vec3(held.x, uBeamPosition.y, held.y) - p;
        #else
          vec3 to = uBeamPosition - p;
        #endif
        float d = max(length(to), 0.3);
        to /= d;
        float cone = smoothstep(uBeam.y, mix(uBeam.y, 1.0, 0.7), dot(-to, uBeamDirection));
        float reach = max(0.0, 1.0 - pow(d / 34.0, 4.0));
        return max(dot(n, to), 0.0) * uBeam.x * reach * (cone * 0.6 / (d * d) + uSpill / 280.0 / pow(d, 1.5));
      }
    #endif

    // What the floor sees: walls and ceiling with their baked light, plus the
    // fixtures themselves, softened by roughness and distance.
    vec3 traceReflection(vec3 ro, vec3 rd, float rough) {
      vec3 hn = vec3(0.0);
      float t = traceMaze(ro, rd, 40.0, 14, hn);
      if (t < 0.0) return vec3(0.0);
      vec3 hp = ro + rd * t;
      float lod = clamp(log2(1.0 + t * rough * 160.0), 0.0, 9.0);
      vec3 albedo = hn.y < -0.5
        ? uCeilingColor * textureLod(uCeilingMap, hp.xz * uReflectTiles.y, lod).rgb
        : uWallColor * textureLod(uWallMap, vec2(abs(hn.x) > 0.5 ? hp.z : hp.x, hp.y) * uReflectTiles.x, lod).rgb;
      vec3 c = albedo * bakedLight(lmAddress(hp + hn * 0.02, hn)) * RECIPROCAL_PI;
      #ifdef HAS_BEAM
        c += albedo * vec3(1.0, 0.94, 0.83) * torch(hp, hn) * uFade * RECIPROCAL_PI;
      #endif
      #ifdef HAS_BELL
        float lit = lightsOn(hp.xz + hn.xz * 0.2);
        c *= lit;
      #else
        const float lit = 1.0;
      #endif

      ivec2 grid = ivec2(uGrid.xy);
      ivec2 cell = ivec2(floor((hp.xz + hn.xz * 0.1) / uGrid.z));
      if (cell.x >= 0 && cell.y >= 0 && cell.x < grid.x && cell.y < grid.y) {
        vec4 f = texelFetch(uFixtures, cell, 0);
        if (f.w > 0.0) {
          vec4 g = texelFetch(uFixtures, cell + ivec2(0, grid.y), 0);
          float tf = (f.y - ro.y) / max(rd.y, 1e-3);
          // Bulbs are met at closest approach, panels where the ray crosses them
          bool panel = g.x > 0.3;
          if (!panel) tf = dot(f.xyz - ro, rd);
          vec3 d = ro + rd * tf - f.xyz;
          bool ahead = tf > 0.0 && tf < t + 0.4;
          tf = max(tf, 0.0);
          float soft = 0.02 + rough * tf * 0.55;
          vec2 e = panel ? abs(d.xz) - g.xy : vec2(length(d) - 0.09);
          float cover = panel
            ? smoothstep(soft, -soft, e.x) * smoothstep(soft, -soft, e.y)
            : smoothstep(soft, -soft, e.x) * min(1.0, 0.012 / (soft * soft));
          float live = g.z < 0.5 ? 1.0 : (g.z < 1.5 ? uFlick.x : uFlick.y);
          c += uFlickColor * (ahead ? f.w * cover * live * lit * uFade : 0.0);
        }
      }
      return c;
    }
  #endif
  #ifdef MAZE_WATER
    ${WATER_GLSL}
  #endif
`;

// Surface detail is packed with the normal: rgb = normal, a = roughness.
const ROUGHNESS = /* glsl */ `
  float roughnessFactor = roughness;
  #ifdef USE_NORMALMAP
    roughnessFactor *= texture2D( normalMap, vNormalMapUv ).a;
  #endif
  #ifdef MAZE_PROPS
    roughnessFactor = vPbr.x;
  #endif
`;

const METALNESS = /* glsl */ `
  float metalnessFactor = metalness;
  #ifdef MAZE_WATER
    totalEmissiveRadiance = waterGlow * uFade;
  #endif
  #ifdef MAZE_PROPS
    metalnessFactor = vPbr.y;
    totalEmissiveRadiance = vColor.rgb * (vPbr.z * uFade * (vPbr.w < 0.5 ? 1.0 : (vPbr.w < 1.5 ? uFlick.x : uFlick.y)));
    #ifdef HAS_BELL
      if (vPbr.w > -0.5) totalEmissiveRadiance *= lightsOn(vWorldPos.xz);
    #endif
    #ifdef MAZE_NEGATIVE
      diffuseColor.rgb *= 1.0 - 0.97 * step(0.001, vPbr.z);
      totalEmissiveRadiance = vec3(0.0);
    #endif
  #endif
`;

const MACRO = /* glsl */ `
  #include <color_fragment>
  #ifdef MAZE_MACRO
    vec3 macroPos = vWorldPos;
    #ifdef HAS_STOREYS
      // Repeats of the building must look the same, or crossing between them shows
      macroPos.y = mod(macroPos.y + 0.05, uStack.x * uGrid.w);
    #endif
    vec2 macroUv = (macroPos.xz + macroPos.yy * vec2(0.31, 0.17)) * 0.043;
    vec4 macro = texture2D(uMacro, macroUv);
    float broad = texture2D(uMacro, macroUv * 0.31 + 0.4).g;
    diffuseColor.rgb *= 0.72 + 0.34 * macro.r + 0.24 * broad;
  #endif
  #ifdef MAZE_FLOW
    // Water running down a slide: streaks at two speeds, breaking up where they meet
    vec4 streakA = texture2D(uMacro, vec2(vFlow.x * 0.55, vFlow.y * 0.05 - uTime * 0.31));
    vec4 streakB = texture2D(uMacro, vec2(vFlow.x * 0.9 + 0.4, vFlow.y * 0.11 - uTime * 0.52));
    float foam = smoothstep(0.42, 0.72, 0.5 * (streakA.r + streakB.g)) * smoothstep(0.52, 0.3, abs(vFlow.x));
    diffuseColor.rgb *= 0.75 + 0.9 * foam;
  #endif
  #ifdef MAZE_WATER
    vec3 waterFacing = waterNormal(vWorldPos);
    vec3 waterGlow = vec3(0.0);
    {
      vec3 toWater = vWorldPos - EYE;
      float eye = length(toWater);
      diffuseColor.rgb = basinColor(vWorldPos, refract(toWater / eye, waterFacing, 1.0 / 1.33), eye, waterGlow);
    }
  #endif
`;

const BAKED = /* glsl */ `
  #include <lights_fragment_maps>
  {
    vec4 l0 = texture2D(uLight0, vLightUv);
    vec4 l1 = texture2D(uLight1, vLightUv);
    vec3 baked = (l0.rgb + uFlickColor * (l0.a * uFlick.x + l1.a * uFlick.y)) * uFade;
    #ifdef HAS_BELL
      baked *= lightsOn(vWorldPos.xz + (vec4(nonPerturbedNormal, 0.0) * viewMatrix).xz * 0.3);
    #endif
    float total = dot(l0.rgb, vec3(0.2126, 0.7152, 0.0722)) + l0.a + l1.a;
    float len = length(l1.rgb);
    // How much of the light agrees on a direction: 1 = a single lamp
    float focus = clamp(len / max(total, 1e-4), 0.0, 1.0);
    vec3 dir = normalize((viewMatrix * vec4(l1.rgb / max(len, 1e-5), 0.0)).xyz);
    float flat_ = max(dot(nonPerturbedNormal, dir), 0.2);
    float bump = max(dot(normal, dir), 0.0);
    // Replaces scene ambient rather than adding to it: that light is only there
    // for things the bake doesn't cover, like the VR controllers.
    irradiance = baked * mix(1.0, min(bump / flat_, 1.8), focus * 0.9);
    #ifdef HAS_WATER
      #ifdef MAZE_MACRO
        irradiance *= shimmer(vWorldPos, normalize((vec4(nonPerturbedNormal, 0.0) * viewMatrix).xyz));
      #endif
    #endif
    #ifdef MAZE_NEGATIVE
      // What light there is takes light away, the flashlight's most of all
      vec3 torchlight = reflectedLight.directDiffuse / max(diffuseColor.rgb, vec3(0.02));
      reflectedLight.directDiffuse = vec3(0.0);
      reflectedLight.directSpecular = vec3(0.0);
      // Lamps here are warm, so what they leave behind is cold. Not very.
      irradiance = mix(irradiance, vec3(dot(irradiance, vec3(0.3, 0.6, 0.1))), 0.72);
      irradiance = vec3(3.4, 3.3, 3.05) * uFade / (1.0 + 2.6 * irradiance * irradiance + 5.0 * torchlight);
      irradiance *= 0.55 + 0.45 * min(bump / flat_, 1.4);
      focus = 0.0;
    #endif
    #ifdef MAZE_INK
      // Paper is as bright as paper is, all over
      irradiance = vec3(PI * uFade);
      focus = 0.0;
    #endif
    vec3 beam = baked * (focus * bump / flat_);
    reflectedLight.directSpecular += beam * BRDF_GGX(dir, geometryViewDir, normal, material);

    #ifdef MAZE_REFLECT
      vec3 viewDir = normalize(vWorldPos - EYE);
      vec3 bumped = normalize((vec4(normal, 0.0) * viewMatrix).xyz);
      #ifdef MAZE_WATER
        vec3 mirror = reflect(viewDir, bumped);
      #else
        vec3 mirror = reflect(viewDir, normalize(mix(vec3(0.0, 1.0, 0.0), bumped, 0.35)));
      #endif
      mirror.y = max(mirror.y, 0.01);
      float gloss = 1.0 - material.roughness;
      float fresnel = 0.04 + 0.96 * pow(1.0 - clamp(-viewDir.y, 0.0, 1.0), 5.0);
      float k = fresnel * gloss * gloss;
      #ifdef MAZE_WATER
        // From level with the deck, or the floor of the next cell gets in the way
        const float lift = ${(WATER_DROP + 0.01).toFixed(3)};
      #else
        const float lift = 0.01;
      #endif
      if (k > 0.004) {
        reflectedLight.indirectSpecular +=
          traceReflection(vWorldPos + vec3(0.0, lift, 0.0), normalize(mirror), material.roughness * material.roughness) * k;
      }
    #endif
  }
`;

const NORMAL = /* glsl */ `
  #include <normal_fragment_maps>
  #ifdef MAZE_FLOW
    normal = normalize(normal + 0.7 * vec3(streakA.r - 0.5, streakB.g - 0.5, streakA.b - 0.5));
  #endif
  #ifdef MAZE_WATER
    normal = normalize((viewMatrix * vec4(waterFacing, 0.0)).xyz);
  #endif
`;

// Runs before tone mapping. The air between camera and surface picks up the
// light that is actually in it, sampled from the baked floor along the ray.
const FOG = /* glsl */ `
  #include <opaque_fragment>
  {
    vec3 ray = vWorldPos - EYE;
    float dist = length(vViewPosition);
    vec3 air = vec3(0.0);
    #ifdef MAZE_MINIATURE
      const bool hazy = false;
    #else
      bool hazy = uHaze > 0.0;
    #endif
    if (hazy) {
      float reach = min(dist, 26.0) / dist;
      float jitter = ditherNoise(gl_FragCoord.xy);
      for (int i = 0; i < 4; i++) {
        vec3 q = EYE + ray * (reach * (float(i) + jitter) * 0.25);
        // One read each: the second flicker channel is lost in the air anyway
        #ifdef HAS_STOREYS
          vec4 lit = textureLod(uLight0, lmAddress(toPlan(q), vec3(0.0, 1.0, 0.0)), 0.0);
        #else
          vec4 lit = textureLod(uLight0, q.xz * uAtlas.x / uAtlasSize, 0.0);
        #endif
        vec3 glow = lit.rgb + uFlickColor * (lit.a * uFlick.x);
        #ifdef HAS_BELL
          glow *= lightsOn(q.xz);
        #endif
        air += glow;
      }
      air *= uFade * 0.25 * uHaze * (1.0 - exp(-dist * 0.09));
    }
    #ifdef USE_FOG
      float clear = exp(-fogDensity * fogDensity * dist * dist);
      gl_FragColor.rgb = gl_FragColor.rgb * clear + fogColor * ((1.0 - clear) * uFade);
    #endif
    gl_FragColor.rgb += air;
  }
`;

export interface MazeMaterialOptions {
  kind: "surface" | "props" | "picture" | "water" | "flow";
  color?: THREE.Color;
  map?: THREE.Texture | null;
  detail?: THREE.Texture | null;
  roughness?: number;
  normalScale?: number;
  uniforms: WorldUniforms;
  /** The level has pools in it. */
  water?: boolean;
  /** Floors at different heights, or tunnels. */
  relief?: boolean;
  /** The lights go out when the bell does. */
  bell?: boolean;
  /** Drawn, not lit. */
  ink?: boolean;
  /** Light and dark have changed places. */
  negative?: boolean;
  /** The level, only smaller: the air in it isn't its own. */
  miniature?: boolean;
  /** The level isn't where its plan says. */
  bend?: boolean;
  /** Multi-storey level. */
  storeys?: boolean;
  reflection?: {
    fixtures: THREE.Texture;
    wallMap: THREE.Texture;
    ceilingMap: THREE.Texture;
    wallColor: THREE.Color;
    ceilingColor: THREE.Color;
    tiles: THREE.Vector2;
    /** Reflect the flashlight too, with this much of it scattered about. */
    beam?: number;
    pillars: boolean;
    chambers: boolean;
  };
}

/** The same, only you can see through it. */
export function seeThrough(material: THREE.Material, opacity: number): THREE.Material {
  const copy = material.clone();
  // None of this is copied
  Object.assign(copy, { defines: { ...(material as THREE.Material & { defines?: Record<string, string> }).defines }, transparent: true, opacity, depthWrite: false });
  copy.onBeforeCompile = material.onBeforeCompile;
  copy.customProgramCacheKey = material.customProgramCacheKey;
  return copy;
}

/**
 * MeshStandardMaterial with its light loop fed from the bake. Real lights still
 * work on top, which is how the flashlight gets in.
 */
export function makeMazeMaterial(o: MazeMaterialOptions): THREE.MeshStandardMaterial {
  const material = new THREE.MeshStandardMaterial({
    map: o.map ?? null,
    normalMap: o.detail ?? null,
    roughness: o.roughness ?? 1,
    metalness: 0,
    vertexColors: true,
  });
  material.normalScale.setScalar(o.normalScale ?? 1);

  const defines: Record<string, string> = { STANDARD: "" };
  if (o.kind === "props" || o.kind === "flow") defines.MAZE_PROPS = "";
  if (o.kind === "flow") defines.MAZE_FLOW = "";
  if (o.kind === "surface") defines.MAZE_MACRO = "";
  if (o.kind === "water") defines.MAZE_WATER = "";
  if (o.water) Object.assign(defines, { HAS_WATER: "", LAMPS });
  if (o.relief) defines.HAS_RELIEF = "";
  if (o.bell) defines.HAS_BELL = "";
  if (o.ink) defines.MAZE_INK = "";
  if (o.bend) defines.HAS_BEND = "";
  if (o.negative) defines.MAZE_NEGATIVE = "";
  if (o.miniature) defines.MAZE_MINIATURE = "";
  if (o.storeys) Object.assign(defines, STACK_DEFINES);
  const uniforms: Record<string, THREE.IUniform> = { ...o.uniforms };
  if (o.reflection) {
    defines.MAZE_REFLECT = "";
    if (o.reflection.beam !== undefined) {
      defines.HAS_BEAM = "";
      Object.assign(uniforms, flashlightUniforms, { uSpill: { value: o.reflection.beam } });
    }
    if (o.reflection.pillars) defines.HAS_PILLARS = "";
    if (o.reflection.chambers) defines.HAS_CHAMBERS = "";
    Object.assign(uniforms, {
      uFixtures: { value: o.reflection.fixtures },
      uWallMap: { value: o.reflection.wallMap },
      uCeilingMap: { value: o.reflection.ceilingMap },
      uWallColor: { value: o.reflection.wallColor },
      uCeilingColor: { value: o.reflection.ceilingColor },
      uReflectTiles: { value: o.reflection.tiles },
    });
  }
  // Present on every material at runtime, but missing from three's typings here
  Object.assign(material, { defines });

  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        /* glsl */ `#include <common>
        attribute vec2 lightUv;
        varying vec2 vLightUv;
        varying vec3 vWorldPos;
        #ifdef HAS_BEND
          attribute vec3 plan;
        #endif
        #ifdef MAZE_PROPS
          attribute vec4 pbr;
          varying vec4 vPbr;
        #endif
        #ifdef MAZE_FLOW
          varying vec2 vFlow;
        #endif`
      )
      .replace(
        "#include <begin_vertex>",
        /* glsl */ `#include <begin_vertex>
        vLightUv = lightUv;
        #ifdef HAS_BEND
          vWorldPos = plan;
        #else
          vWorldPos = (modelMatrix * vec4(position, 1.0)).xyz;
        #endif
        #ifdef MAZE_PROPS
          vPbr = pbr;
        #endif
        #ifdef MAZE_FLOW
          vFlow = uv;
        #endif`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <lights_physical_pars_fragment>", `#include <lights_physical_pars_fragment>\n${FRAGMENT_PARS}`)
      .replace("#include <color_fragment>", MACRO)
      .replace("#include <roughnessmap_fragment>", ROUGHNESS)
      .replace("#include <metalnessmap_fragment>", METALNESS)
      .replace("#include <normal_fragment_maps>", NORMAL)
      .replace("#include <lights_fragment_maps>", BAKED)
      .replace("#include <opaque_fragment>", FOG)
      .replace("#include <fog_fragment>", "");
  };
  // Materials differ only by defines and maps, both already part of the key.
  material.customProgramCacheKey = () => "maze";
  return material;
}
