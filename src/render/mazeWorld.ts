import * as THREE from "three";
import { type LevelConfig, type TextureSpec, type NormalMapSpec } from "../types/LevelConfig";
import { type LightFixture } from "../utils/lightPlacement";
import { loadNormalMapFromSpec, loadTextureFromSpec } from "../utils/textureLoader";
import { fixtureLight } from "./fixtures";
import { LightmapBaker, type BakeSurface } from "./lightmapBaker";
import { buildMazeGeometry } from "./mazeGeometry";
import { type MazeLayout } from "./mazeLayout";
import { makeFixtureTexture, makeMazeMaterial, makeWorldUniforms, type WorldUniforms } from "./mazeMaterial";
import { renderPictures, renderSurface, withTarget, type SurfaceTextures } from "./surfaceTextures";

/** Below this the floor is polished enough to be worth tracing reflections in. */
const REFLECTIVE_ROUGHNESS = 0.75;
const BAKE_PASSES_PER_FRAME = 3;
const FADE_SECONDS = 1.6;

interface LoadedSurface {
  map: THREE.Texture | null;
  detail: THREE.Texture | null;
  tile: number;
}

/**
 * Everything static about a level: textures, merged geometry and baked light.
 * Built once, then only `update()` runs per frame.
 */
export class MazeWorld {
  readonly group = new THREE.Group();
  readonly uniforms: WorldUniforms;

  private baker: LightmapBaker;
  private disposables: Array<{ dispose(): void }> = [];
  private time = 0;
  private compiling: Promise<void> | null = null;
  private compiled = false;

  static async load(
    gl: THREE.WebGLRenderer,
    layout: MazeLayout,
    fixtures: LightFixture[],
    config: LevelConfig,
    seed: number
  ): Promise<MazeWorld> {
    const owned: Array<{ dispose(): void }> = [];
    const load = async (
      name: string,
      spec: TextureSpec | undefined,
      normalSpec: NormalMapSpec | undefined
    ): Promise<LoadedSurface> => {
      const out: LoadedSurface = { map: null, detail: null, tile: spec?.tileSize ?? layout.cellSize };
      try {
        if (spec?.type === "surface") {
          const s = await renderSurface(gl, spec, name === "wall");
          owned.push(s);
          out.map = s.map;
          out.detail = s.detail;
        } else if (spec) {
          out.map = await loadTextureFromSpec(spec);
          owned.push(out.map);
        }
      } catch (err) {
        console.error(`MazeWorld: failed to load ${name} texture`, err);
      }
      if (normalSpec) {
        out.detail = loadNormalMapFromSpec(normalSpec);
        owned.push(out.detail);
        const tile = normalSpec.tileSize ?? out.tile;
        out.detail.repeat.setScalar(1 / tile);
      } else out.detail?.repeat.setScalar(1 / out.tile);
      out.map?.repeat.setScalar(1 / out.tile);
      return out;
    };

    const [wall, floor, ceiling] = await Promise.all([
      load("wall", config.wallTexture, config.wallNormalMap),
      load("floor", config.floorTexture, config.floorNormalMap),
      load("ceiling", config.ceilingTexture, config.ceilingNormalMap),
    ]);
    let paint: SurfaceTextures | null = null;
    if (config.pictures) {
      paint = await renderPictures(gl, seed);
      owned.push(paint);
    }
    const world = new MazeWorld(gl, layout, fixtures, config, seed, { wall, floor, ceiling }, paint, owned);
    await world.baker.compile(gl);
    return world;
  }

  private constructor(
    gl: THREE.WebGLRenderer,
    layout: MazeLayout,
    fixtures: LightFixture[],
    config: LevelConfig,
    seed: number,
    surfaces: Record<"wall" | "floor" | "ceiling", LoadedSurface>,
    paint: SurfaceTextures | null,
    owned: Array<{ dispose(): void }>
  ) {
    this.disposables = owned;
    const bakeSurface = (s: LoadedSurface, color: string): BakeSurface => ({
      color: new THREE.Color(color),
      map: s.map,
      tile: s.tile,
    });
    const lights = fixtures
      .map((f) => fixtureLight(f, layout.cellSize, layout.wallHeight, config.lightIntensity ?? 1))
      .filter((l) => l !== null);
    this.baker = new LightmapBaker(
      gl,
      layout,
      lights,
      {
        wall: bakeSurface(surfaces.wall, config.wallColor),
        floor: bakeSurface(surfaces.floor, config.floorColor),
        ceiling: bakeSurface(surfaces.ceiling, config.ceilingColor),
      },
      config.ambientLight
    );

    this.uniforms = makeWorldUniforms(
      layout, this.baker.atlas, this.baker.target, this.baker.wallTexture, fixtures,
      { haze: config.haze ?? 0 }
    );
    const macro = this.uniforms.uMacro.value as THREE.Texture;
    const fixtureTexture = makeFixtureTexture(layout, fixtures);
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
    this.disposables.push(macro, fixtureTexture, white);

    const geometry = buildMazeGeometry(layout, this.baker.atlas, config, fixtures, seed);
    const { uniforms } = this;

    // Created first on purpose: three draws opaque objects in material order,
    // and walls hide most of the floor and ceiling behind them.
    const wallMaterial = makeMazeMaterial({
      kind: "surface",
      map: surfaces.wall.map,
      detail: surfaces.wall.detail,
      roughness: config.wallRoughness,
      normalScale: config.wallNormalScale,
      uniforms,
    });
    const propMaterial = makeMazeMaterial({ kind: "props", uniforms });
    const floorRoughness = config.floorRoughness ?? 1;
    const floorMaterial = makeMazeMaterial({
      kind: "surface",
      map: surfaces.floor.map,
      detail: surfaces.floor.detail,
      roughness: floorRoughness,
      normalScale: config.floorNormalScale,
      uniforms,
      reflection:
        floorRoughness < REFLECTIVE_ROUGHNESS
          ? {
              fixtures: fixtureTexture,
              wallMap: surfaces.wall.map ?? white,
              ceilingMap: surfaces.ceiling.map ?? white,
              wallColor: new THREE.Color(config.wallColor),
              ceilingColor: new THREE.Color(config.ceilingColor),
              tiles: new THREE.Vector2(1 / surfaces.wall.tile, 1 / surfaces.ceiling.tile),
              pillars: layout.pillars.length > 0,
              chambers: layout.maxHeight > layout.wallHeight,
            }
          : undefined,
    });
    const ceilingMaterial = makeMazeMaterial({
      kind: "surface",
      map: surfaces.ceiling.map,
      detail: surfaces.ceiling.detail,
      roughness: config.ceilingRoughness,
      normalScale: config.ceilingNormalScale,
      uniforms,
    });

    const add = (g: THREE.BufferGeometry, m: THREE.Material, castShadow: boolean) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.disposables.push(g);
    };
    geometry.walls.forEach((g) => add(g, wallMaterial, true));
    geometry.props.forEach((g) => add(g, propMaterial, true));
    add(geometry.floor, floorMaterial, false);
    add(geometry.ceiling, ceilingMaterial, false);
    this.disposables.push(wallMaterial, propMaterial, floorMaterial, ceilingMaterial);

    if (geometry.pictures && paint) {
      const material = makeMazeMaterial({ kind: "picture", map: paint.map, detail: paint.detail, uniforms });
      add(geometry.pictures, material, false);
      this.disposables.push(material);
    }

    this.group.visible = false;
  }

  /** Continues the bake, then fades the lights up and keeps the tubes flickering. */
  update(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, delta: number) {
    if (!this.compiling) this.compiling = this.compile(gl, scene, camera);
    if (!this.baker.done) this.baker.step(gl, BAKE_PASSES_PER_FRAME);
    if (!this.baker.done || !this.compiled) return;
    this.group.visible = true;
    this.time += Math.min(delta, 0.1);
    this.uniforms.uFade.value = THREE.MathUtils.smoothstep(this.time, 0.1, FADE_SECONDS);
    this.uniforms.uFlick.value.set(flicker(this.time, 0), flicker(this.time, 37.7));
  }

  /** Compile the real materials while the bake runs, so revealing them doesn't hitch. */
  private async compile(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    if (!gl.xr.isPresenting) {
      // Matches PostEffects: linear HDR output, no tone mapping
      const probe = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
      this.group.visible = true;
      const ready = withTarget(gl, probe, () => gl.compileAsync(this.group, camera, scene));
      this.group.visible = false;
      await ready;
      probe.dispose();
    }
    this.compiled = true;
  }

  dispose() {
    this.baker.dispose();
    for (const d of this.disposables) d.dispose();
    this.group.clear();
  }
}

/** A failing ballast: steady hum, broken by bursts of stutter and brief dropouts. */
function flicker(time: number, phase: number): number {
  const t = time + phase;
  const noise = (n: number) => {
    const s = Math.sin(n * 127.1 + phase) * 43758.5453;
    return s - Math.floor(s);
  };
  const hum = 0.95 + 0.05 * Math.sin(t * 47);
  const failing = noise(Math.floor(t / 1.7)) < 0.32;
  if (!failing) return hum;
  const stutter = noise(Math.floor(t * 17) + 911);
  return stutter < 0.4 ? 0.12 : stutter < 0.6 ? 0.55 : hum;
}
