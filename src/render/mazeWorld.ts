import * as THREE from "three";
import { type LevelConfig, type TextureSpec, type NormalMapSpec } from "../types/LevelConfig";
import { type LightFixture } from "../utils/lightPlacement";
import { loadNormalMapFromSpec, loadTextureFromSpec } from "../utils/textureLoader";
import { Bell, Shy, ringBell } from "./bell";
import { makeContactShadows } from "./contactShadows";
import { letter, makeLitMaterial } from "./lettering";
import { fixtureLight } from "./fixtures";
import { LightmapBaker, type BakeSurface } from "./lightmapBaker";
import { buildMazeGeometry } from "./mazeGeometry";
import { type MazeLayout } from "./mazeLayout";
import { makeFixtureTexture, makeMazeMaterial, makeWorldUniforms, type WorldUniforms } from "./mazeMaterial";
import { type Moment } from "./live";
import { makeSky } from "./sky";
import { buildStackGeometry } from "./stackGeometry";
import { makeWaterTextures } from "./water";
import { renderPictures, renderSurface, withTarget, type SurfaceTextures } from "./surfaceTextures";

/** Below this the floor is polished enough to be worth tracing reflections in. */
const REFLECTIVE_ROUGHNESS = 0.75;
const BAKE_PASSES_PER_FRAME = 3;
const FADE_SECONDS = 1.6;
/** How many storeys away furniture and banisters are still worth drawing. */
const DETAIL_STOREYS = 3;
/** Metres to the nearest part of a block before it swaps to its simpler version. */
const LOD_DISTANCE = 7;
/** Likewise for the flashlight's shadows: of whole floors, and of the fiddly bits. */
const SHADOW_STOREYS = 2.6;
const DETAIL_SHADOW_STOREYS = 1.1;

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
  private water: MazeLayout["water"];
  private bend: MazeLayout["bend"];
  /** Where the camera is on the plan. */
  private eye = new THREE.Vector3();
  private lastEye: THREE.Vector3 | null = null;
  /** Multi-storey levels: every copy of every block, with the height of its middle. */
  private bell: Bell | null = null;
  private shy: Shy | null = null;
  /** Moves whatever moves. */
  private live?: (now: Moment) => void;
  /** The light in the model, and how to work out where to put it. */
  private mote: { mesh: THREE.Mesh; at(eye: THREE.Vector3): void } | null = null;
  /** Things that light themselves, and have to be faded up by hand. */
  private lit: Array<{ material: THREE.MeshBasicMaterial; color: THREE.Color }> = [];
  private restless: MazeLayout["restless"];
  /** One mesh for each restless site. */
  private partitions: THREE.Mesh[] = [];
  private sinceMove = 0;
  private facing = new THREE.Vector3();
  private stacked: Array<{ mesh: THREE.Mesh; y: number; range: number; shadowRange: number; lod?: "near" | "far" }> = [];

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
      .map((f, i) => fixtureLight(
        f, layout.cellSize, ceilingOver(layout, f, i), config.lightIntensity ?? 1,
        layout.stack ? undefined : layout.floorAt(f.cell.x, f.cell.z)
      ))
      .filter((l) => l !== null)
      .concat(layout.stack?.lights ?? [], layout.props?.pieces.flatMap((p) => p.lights) ?? []);
    this.water = layout.water;
    this.bend = layout.bend;
    const water = makeWaterTextures(layout.water, config.pools?.color ?? "#74e0e0", config.pools?.murk);
    if (water) this.disposables.push(water);
    this.baker = new LightmapBaker(
      gl,
      layout,
      lights,
      {
        wall: bakeSurface(surfaces.wall, config.wallColor),
        floor: bakeSurface(surfaces.floor, config.floorColor),
        ceiling: bakeSurface(surfaces.ceiling, config.ceilingColor),
      },
      config.ambientLight,
      water?.uniforms
    );

    this.uniforms = makeWorldUniforms(
      layout, this.baker.atlas, this.baker.target, this.baker.wallTexture, this.baker.cellTexture, fixtures,
      { haze: config.haze ?? 0 }
    );
    Object.assign(this.uniforms, water?.uniforms);
    if (config.bell && !layout.stack) {
      this.bell = new Bell(layout, config.bell);
      this.uniforms.uBell = { value: this.bell.texture };
      this.disposables.push(this.bell.texture);
    }
    if (config.shy && !layout.stack && !this.bell) {
      this.shy = new Shy(layout, config.shy);
      this.uniforms.uBell = { value: this.shy.texture };
      this.disposables.push(this.shy.texture);
    }
    const macro = this.uniforms.uMacro.value as THREE.Texture;
    const fixtureTexture = makeFixtureTexture(layout, fixtures);
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
    this.disposables.push(macro, fixtureTexture, white);

    const { uniforms } = this;
    const { stack } = layout;
    const storeys = stack !== undefined;
    const relief = layout.relief !== undefined;
    const extras = { bell: this.bell !== null || this.shy !== null, ink: config.ink !== undefined, negative: config.negative, bend: layout.bend !== undefined };

    // Created first on purpose: three draws opaque objects in material order,
    // and walls hide most of the floor and ceiling behind them.
    const wallMaterial = makeMazeMaterial({
      kind: "surface",
      map: surfaces.wall.map,
      detail: surfaces.wall.detail,
      roughness: config.wallRoughness,
      normalScale: config.wallNormalScale,
      water: water !== null,
      uniforms,
      storeys,
      relief,
      ...extras,
    });
    const propMaterial = makeMazeMaterial({ kind: "props", uniforms, storeys, relief, ...extras });
    const floorRoughness = config.floorRoughness ?? 1;
    const reflection = {
      fixtures: fixtureTexture,
      wallMap: surfaces.wall.map ?? white,
      ceilingMap: surfaces.ceiling.map ?? white,
      wallColor: new THREE.Color(config.wallColor),
      ceilingColor: new THREE.Color(config.ceilingColor),
      tiles: new THREE.Vector2(1 / surfaces.wall.tile, 1 / surfaces.ceiling.tile),
      // Where there is no other light to speak of, yours is worth a reflection
      beam: config.lightStyle === "none" ? config.flashlightSpill ?? 0 : undefined,
      pillars: layout.pillars.length > 0,
      chambers: layout.maxHeight > layout.wallHeight || layout.relief !== undefined,
    };
    const floorMaterial = makeMazeMaterial({
      kind: "surface",
      map: surfaces.floor.map,
      detail: surfaces.floor.detail,
      roughness: floorRoughness,
      normalScale: config.floorNormalScale,
      uniforms,
      storeys,
      relief,
      ...extras,
      water: water !== null,
      reflection: floorRoughness < REFLECTIVE_ROUGHNESS && !storeys ? reflection : undefined,
    });
    const ceilingMaterial = makeMazeMaterial({
      kind: "surface",
      map: surfaces.ceiling.map,
      detail: surfaces.ceiling.detail,
      roughness: config.ceilingRoughness,
      normalScale: config.ceilingNormalScale,
      water: water !== null,
      uniforms,
      storeys,
      relief,
      ...extras,
    });

    this.disposables.push(wallMaterial, propMaterial, floorMaterial, ceilingMaterial);
    let pictureMaterial: THREE.Material | null = null;
    if (paint) {
      pictureMaterial = makeMazeMaterial({ kind: "picture", map: paint.map, detail: paint.detail, uniforms, storeys, relief, ...extras });
      this.disposables.push(pictureMaterial);
    }
    this.group.visible = false;

    if (stack) {
      const materials = {
        walls: wallMaterial, props: propMaterial, detail: propMaterial, lamps: propMaterial,
        floor: floorMaterial, ceiling: ceilingMaterial, pictures: pictureMaterial,
      };
      // The building repeats above and below itself as far as the fog lets you see
      const period = stack.storeys * stack.rise;
      const sight = config.fog ? Math.min(60, 1.8 / config.fog.density) : 60;
      const copies = Math.ceil(sight / period);
      for (const block of buildStackGeometry(layout, stack, this.baker.atlas, config, seed)) {
        this.disposables.push(block.geometry);
        const material = materials[block.part];
        if (!material) continue;
        for (let k = -copies; k <= copies; k++) {
          const y = k * period + (block.storey + 0.5) * stack.rise;
          const small = block.part === "detail" || block.part === "pictures";
          const range = small ? DETAIL_STOREYS * stack.rise : sight;
          // The player never leaves the middle copy, so some are never in range
          if (Math.max(y - period - 2, -y) > range) continue;
          const mesh = new THREE.Mesh(block.geometry, material);
          mesh.receiveShadow = true;
          mesh.position.y = k * period;
          mesh.updateMatrix();
          mesh.matrixAutoUpdate = false;
          this.group.add(mesh);
          this.stacked.push({
            mesh,
            y,
            range,
            lod: block.lod,
            shadowRange: stack.rise * (
              block.part === "ceiling" || block.part === "pictures" ? 0
                : block.part === "detail" ? DETAIL_SHADOW_STOREYS : SHADOW_STOREYS
            ),
          });
        }
      }
      return;
    }

    const geometry = buildMazeGeometry(layout, this.baker.atlas, config, fixtures, seed);
    const add = (g: THREE.BufferGeometry, m: THREE.Material, castShadow: boolean) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.castShadow = castShadow;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.group.add(mesh);
      this.disposables.push(g);
    };
    geometry.walls.forEach((g) => add(g, wallMaterial, true));
    geometry.caverns.forEach((g) => add(g, wallMaterial, true));
    geometry.props.forEach((g) => add(g, propMaterial, true));
    if (geometry.slides.length) {
      const flowMaterial = makeMazeMaterial({ kind: "flow", uniforms, relief, ...extras, water: true });
      this.disposables.push(flowMaterial);
      for (const { shell, flow } of geometry.slides) {
        add(shell, propMaterial, true);
        add(flow, flowMaterial, false);
      }
    }
    add(geometry.floor, floorMaterial, false);
    if (geometry.ceiling) add(geometry.ceiling, ceilingMaterial, false);
    if (config.sky) {
      const sky = makeSky(config.sky, this.uniforms.uFade);
      this.group.add(sky);
      this.disposables.push(sky.geometry, sky.material as THREE.Material);
    }
    this.restless = layout.restless;
    geometry.partitions.forEach((g, i) => {
      add(g, wallMaterial, true);
      const mesh = this.group.children[this.group.children.length - 1] as THREE.Mesh;
      mesh.visible = layout.restless!.sites[i].up;
      this.partitions.push(mesh);
    });
    if (geometry.water) {
      // Last, so that the deck in front of it is already there to hide it
      const waterMaterial = makeMazeMaterial({ kind: "water", roughness: 0.06, uniforms, relief, ...extras, water: true, reflection });
      this.disposables.push(waterMaterial);
      add(geometry.water, waterMaterial, false);
    }
    if (geometry.pictures && pictureMaterial) add(geometry.pictures, pictureMaterial, false);
    if (geometry.labels.length) {
      const { texture, lit, plain } = letter(layout, this.baker.atlas, geometry.labels);
      this.disposables.push(texture);
      if (lit) {
        const material = makeLitMaterial(texture);
        this.lit.push({ material, color: new THREE.Color().setScalar(config.negative ? 0 : 1.25) });
        this.disposables.push(material);
        add(lit, material, false);
      }
      if (plain) {
        const material = makeMazeMaterial({ kind: "picture", map: texture, roughness: 0.7, uniforms, relief, ...extras });
        this.disposables.push(material);
        add(plain, material, false);
      }
    }
    const shadows = !config.negative && !config.pools && makeContactShadows(layout, this.baker.atlas);
    if (shadows) {
      this.group.add(shadows);
      this.disposables.push(shadows.geometry, shadows.material as THREE.Material);
    }
    this.live = layout.live?.build({
      layout, atlas: this.baker.atlas, material: propMaterial, group: this.group, fade: this.uniforms.uFade,
      own: (thing) => {
        this.disposables.push(thing);
        return thing;
      },
    });
    if (config.model) {
      const { x, z, y, scale } = config.model;
      const [wx, wz] = layout.bend?.point(x, z) ?? [x, z];
      const model = new THREE.Group();
      const small = { uniforms, relief, ...extras, miniature: true };
      const [walls, props, floor] = [
        makeMazeMaterial({ kind: "surface", map: surfaces.wall.map, detail: surfaces.wall.detail, roughness: config.wallRoughness, ...small }),
        makeMazeMaterial({ kind: "props", ...small }),
        makeMazeMaterial({ kind: "surface", map: surfaces.floor.map, detail: surfaces.floor.detail, roughness: floorRoughness, ...small }),
      ];
      this.disposables.push(walls, props, floor);
      // The same walls, the same furniture, and no roof on
      for (const [parts, material] of [[geometry.walls, walls], [geometry.props, props], [[geometry.floor], floor]] as const) {
        for (const g of parts) {
          const mesh = new THREE.Mesh(g, material);
          mesh.receiveShadow = true;
          model.add(mesh);
        }
      }
      const [mx, mz] = layout.bend?.point((layout.nx * layout.cellSize) / 2, (layout.nz * layout.cellSize) / 2) ?? [layout.nx * 2, layout.nz * 2];
      model.scale.setScalar(1 / scale);
      model.position.set(wx - mx / scale, y, wz - mz / scale);
      this.group.add(model);
      const glow = new THREE.MeshBasicMaterial({ color: "#ffd08a" });
      this.lit.push({ material: glow, color: new THREE.Color("#ff9a3a").multiplyScalar(6) });
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.017, 12, 8), glow);
      const lamp = new THREE.PointLight("#ff9a4a", 0.12, 0.7, 2);
      mesh.add(lamp);
      this.group.add(mesh);
      this.disposables.push(glow, mesh.geometry);
      this.mote = {
        mesh,
        at: (eye) => mesh.position.set(model.position.x + eye.x / scale, y + 1.5 / scale, model.position.z + eye.z / scale),
      };
    }
  }

  /** Continues the bake, then fades the lights up and keeps the tubes flickering. */
  update(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, delta: number) {
    if (!this.compiling) this.compiling = this.compile(gl, scene, camera);
    if (!this.baker.done) this.baker.step(gl, BAKE_PASSES_PER_FRAME);
    if (!this.baker.done || !this.compiled) return;
    this.group.visible = true;
    for (const { mesh, y, range, shadowRange, lod } of this.stacked) {
      const distance = Math.abs(y - camera.position.y);
      mesh.visible = distance < range;
      if (lod && mesh.visible) {
        const { center, radius } = mesh.geometry.boundingSphere!;
        const away = Math.hypot(center.x - camera.position.x, center.y + mesh.position.y - camera.position.y, center.z - camera.position.z);
        mesh.visible = away - radius < LOD_DISTANCE === (lod === "near");
      }
      mesh.castShadow = distance < shadowRange;
    }
    this.time += Math.min(delta, 0.1);
    this.uniforms.uTime.value = this.time;
    this.locate(camera);
    if (this.bell?.update(this.time, this.eye)) ringBell();
    if (this.restless) this.rearrange(this.restless, camera, delta);
    if (this.water) this.stir(this.water, this.eye, Math.max(delta, 1e-3));
    this.shy?.update(this.time, Math.min(delta, 0.1), this.eye);
    this.live?.({ time: this.time, delta: Math.min(delta, 0.1), eye: this.eye, facing: camera.getWorldDirection(this.facing), headset: gl.xr.isPresenting });
    this.mote?.at(camera.getWorldPosition(this.facing));
    for (const { material, color } of this.lit) material.color.copy(color).multiplyScalar(this.uniforms.uFade.value);
    this.uniforms.uFade.value = THREE.MathUtils.smoothstep(this.time, 0.1, FADE_SECONDS);
    this.uniforms.uFlick.value.set(flicker(this.time, 0), flicker(this.time, 37.7));
  }

  private locate(camera: THREE.Camera) {
    const { eye, bend } = this;
    camera.getWorldPosition(eye);
    if (!bend) return;
    [eye.x, eye.z] = bend.plan(eye.x, eye.z);
    this.uniforms.uEye.value.copy(eye);
    const [a, b] = [bend.unbend(eye.x, eye.z, 1, 0), bend.unbend(eye.x, eye.z, 0, 1)];
    this.uniforms.uUnbend.value.set(a[0], b[0], a[1], b[1]);
  }

  /** Move the partitions about behind the player's back. */
  private rearrange(restless: NonNullable<MazeLayout["restless"]>, camera: THREE.Camera, delta: number) {
    this.sinceMove += delta;
    if (this.sinceMove < restless.every) return;
    this.sinceMove = 0;
    camera.getWorldDirection(this.facing);
    if (this.bend) [this.facing.x, this.facing.z] = this.bend.unbend(this.eye.x, this.eye.z, this.facing.x, this.facing.z);
    if (restless.shuffle(this.eye, this.facing)) {
      restless.sites.forEach((site, i) => (this.partitions[i].visible = site.up));
    }
  }

  /** Rings spread from the player while they move through a pool, and die down after. */
  private stir(water: NonNullable<MazeLayout["water"]>, eye: THREE.Vector3, delta: number) {
    const last = (this.lastEye ??= eye.clone());
    const speed = Math.hypot(eye.x - last.x, eye.z - last.z) / delta;
    last.copy(eye);
    const target = water.depthAt(eye.x, eye.z) > 0 ? 0.12 + 0.88 * Math.min(1, speed / 2) : 0;
    this.uniforms.uWade.value += (target - this.uniforms.uWade.value) * (1 - Math.exp(-2.5 * delta));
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

/** Height of the ceiling a fixture hangs from. */
function ceilingOver(layout: MazeLayout, fixture: LightFixture, index: number): number {
  const { stack } = layout;
  if (!stack) return layout.ceilingAt(fixture.cell.x, fixture.cell.z);
  const { storey, fixture: { cell } } = stack.fixtures[index];
  return storey * stack.rise + stack.ceiling(cell.x, cell.z, storey);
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
