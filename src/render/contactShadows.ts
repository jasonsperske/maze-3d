import * as THREE from "three";
import { GeometryBuffer } from "./geometryBuffer";
import { type LightmapAtlas } from "./lightmapAtlas";
import { type MazeLayout } from "./mazeLayout";

const SPREAD = 0.28;
const DARK = { color: new THREE.Color("#000000"), roughness: 1 };

/**
 * The bake doesn't know about things standing on the floor. This is the dark
 * underneath and close around them, laid over it.
 */
export function makeContactShadows(layout: MazeLayout, atlas: LightmapAtlas): THREE.Mesh | null {
  const out = new GeometryBuffer(layout, atlas);
  for (const { placement, x, z, solids } of layout.props?.pieces ?? []) {
    const low = solids.filter(([lo]) => lo[1] < 0.6);
    out.placement = placement;
    out.rigid = [x, z];
    low.forEach(([lo, hi], i) => {
      const [w, d] = [hi[0] - lo[0], hi[2] - lo[2]];
      if (w < 0.05 || d < 0.05) return;
      const s = Math.min(SPREAD, 0.1 + Math.min(w, d) * 0.4);
      const y = 0.006 + (i % 4) * 0.0012;
      const [x0, x1, z0, z1] = [lo[0] - s, hi[0] + s, lo[2] - s, hi[2] + s];
      // Metres from the middle, and how big it is, which is all the shader needs
      out.quad([[x0, y, z1], [x1, y, z1], [x1, y, z0], [x0, y, z0]], [0, 1, 0],
        { ...DARK, roughness: w / 2, metalness: d / 2, emissive: s },
        [-w / 2 - s, d / 2 + s, w / 2 + s, d / 2 + s, w / 2 + s, -d / 2 - s, -w / 2 - s, -d / 2 - s]);
    });
  }
  out.placement = out.rigid = null;
  if (out.empty) return null;
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    // The result is what was there times this
    blending: THREE.CustomBlending, blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcColorFactor,
    blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    vertexShader: /* glsl */ `
      attribute vec4 pbr;
      varying vec2 vAt; varying vec3 vSize; varying float vFar;
      void main() {
        vAt = uv; vSize = pbr.xyz;
        vec4 eye = modelViewMatrix * vec4(position, 1.0);
        vFar = -eye.z;
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      varying vec2 vAt; varying vec3 vSize; varying float vFar;
      void main() {
        vec2 d = max(abs(vAt) - vSize.xy + 0.05, 0.0);
        float dark = 1.0 - smoothstep(0.0, vSize.z + 0.05, length(d));
        gl_FragColor = vec4(vec3(1.0 - 0.62 * dark * dark * smoothstep(26.0, 10.0, vFar)), 1.0);
      }`,
  });
  const mesh = new THREE.Mesh(out.build(), material);
  mesh.renderOrder = 2;
  mesh.matrixAutoUpdate = false;
  return mesh;
}
