import { useEffect, useMemo, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { BLOOM_DOWN, BLOOM_UP, FINAL_FRAGMENT, FULLSCREEN_VERTEX } from "./postShaders";
import { ResolutionGovernor } from "./resolutionGovernor";

const BLOOM_LEVELS = 5;
const MAX_PIXEL_RATIO = 1.5;

export interface PostEffectsProps {
  /** Look applied over the image: "film", "vhs", or anything else for a clean grade. */
  look?: string;
  proximityRef: RefObject<number>;
  /** Per-level tuning knobs from LevelConfig.shaderOptions. */
  options?: Record<string, number>;
  exposure?: number;
  bloom?: number;
}

class PostPipeline {
  readonly governor = new ResolutionGovernor();
  private scene: THREE.WebGLRenderTarget;
  private mips: THREE.WebGLRenderTarget[] = [];
  private down: THREE.ShaderMaterial;
  private up: THREE.ShaderMaterial;
  readonly final: THREE.ShaderMaterial;
  private quad: FullScreenQuad;

  constructor(look: string | undefined) {
    const target = (samples: number, depthBuffer: boolean) =>
      new THREE.WebGLRenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        samples,
        depthBuffer,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
    this.scene = target(4, true);
    for (let i = 0; i < BLOOM_LEVELS; i++) this.mips.push(target(0, false));

    const material = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, extra = {}) =>
      new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERTEX,
        fragmentShader,
        uniforms,
        depthTest: false,
        depthWrite: false,
        toneMapped: false,
        ...extra,
      });
    this.down = material(BLOOM_DOWN, {
      uSource: { value: null },
      uTexel: { value: new THREE.Vector2() },
      uFirst: { value: 0 },
    });
    this.up = material(
      BLOOM_UP,
      { uSource: { value: null }, uTexel: { value: new THREE.Vector2() } },
      { blending: THREE.AdditiveBlending, transparent: true }
    );
    this.final = material(
      FINAL_FRAGMENT,
      {
        uScene: { value: this.scene.texture },
        uBloom: { value: this.mips[0].texture },
        uBloomAmount: { value: 1 },
        uExposure: { value: 1 },
        uTime: { value: 0 },
        uAmount: { value: 0 },
        uAspect: { value: 1 },
      },
      { defines: look === "vhs" ? { LOOK_VHS: "" } : look === "film" ? { LOOK_FILM: "" } : {} }
    );
    this.quad = new FullScreenQuad(this.final);
  }

  resize(width: number, height: number) {
    const w = Math.max(2, Math.round(width));
    const h = Math.max(2, Math.round(height));
    if (this.scene.width === w && this.scene.height === h) return;
    this.scene.setSize(w, h);
    this.mips.forEach((m, i) => m.setSize(Math.max(1, w >> (i + 1)), Math.max(1, h >> (i + 1))));
    this.final.uniforms.uAspect.value = w / h;
  }

  render(gl: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const autoClear = gl.autoClear;
    gl.autoClear = true;
    gl.setRenderTarget(this.scene);
    gl.render(scene, camera);

    gl.autoClear = false;
    let source: THREE.WebGLRenderTarget = this.scene;
    this.quad.material = this.down;
    this.mips.forEach((mip, i) => {
      this.down.uniforms.uSource.value = source.texture;
      this.down.uniforms.uTexel.value.set(1 / source.width, 1 / source.height);
      this.down.uniforms.uFirst.value = i === 0 ? 1 : 0;
      gl.setRenderTarget(mip);
      this.quad.render(gl);
      source = mip;
    });
    this.quad.material = this.up;
    for (let i = BLOOM_LEVELS - 1; i > 0; i--) {
      this.up.uniforms.uSource.value = this.mips[i].texture;
      this.up.uniforms.uTexel.value.set(1 / this.mips[i].width, 1 / this.mips[i].height);
      gl.setRenderTarget(this.mips[i - 1]);
      this.quad.render(gl);
    }

    this.quad.material = this.final;
    gl.setRenderTarget(null);
    this.quad.render(gl);
    gl.autoClear = autoClear;
  }

  dispose() {
    this.scene.dispose();
    this.mips.forEach((m) => m.dispose());
    this.down.dispose();
    this.up.dispose();
    this.final.dispose();
    this.quad.dispose();
  }
}

/**
 * Desktop image pipeline: HDR scene → bloom → tone map and grade → screen.
 *
 * The scene renders at whatever resolution the GPU can hold a steady frame rate
 * at; the final pass always runs at full canvas resolution, so grain, scanlines
 * and the UI stay sharp even when the governor steps in.
 */
export function PostEffects({ look, proximityRef, options, exposure = 1, bloom = 1 }: PostEffectsProps) {
  const { gl, scene, camera } = useThree();
  const pipeline = useMemo(() => new PostPipeline(look), [look]);
  useEffect(() => () => pipeline.dispose(), [pipeline]);

  useFrame(({ size, viewport }, delta) => {
    if (gl.xr.isPresenting) {
      // There is a frame or two of a headset before this unmounts. The full-screen
      // passes' camera would leave its near plane of 0 behind on the session, and
      // with that nothing in the headset has any depth.
      gl.setRenderTarget(null);
      gl.render(scene, camera);
      return;
    }
    const ratio = Math.min(viewport.dpr, MAX_PIXEL_RATIO) * pipeline.governor.sample(delta);
    pipeline.resize(size.width * ratio, size.height * ratio);

    const { uniforms } = pipeline.final;
    uniforms.uTime.value = (uniforms.uTime.value + delta) % 3600;
    uniforms.uExposure.value = exposure;
    uniforms.uBloomAmount.value = 0.055 * bloom;
    const near = proximityRef.current;
    // VHS tracking gets worse near the lights; film grain gets worse away from
    // them, like a camera gaining up in the dark.
    uniforms.uAmount.value =
      look === "vhs"
        ? (0.08 + near * 0.92) * (options?.distortion ?? 1)
        : (0.03 + (1 - near) * 0.03) * (options?.grain ?? 1);

    pipeline.render(gl, scene, camera);
  }, 1);

  return null;
}
