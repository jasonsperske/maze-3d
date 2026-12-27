import * as THREE from "three";

/** Night, all the way round. The stars are where they are for a reason. */
export function makeSky({ color, scattered = false, stars = 1 }: { color: string; scattered?: boolean; stars?: number }, fade: THREE.IUniform<number>): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    defines: scattered ? { SCATTERED: "" } : {},
    uniforms: { uStars: { value: stars }, uColor: { value: new THREE.Color(color) }, uFade: fade },
    vertexShader: /* glsl */ `
      varying vec3 vDirection;
      void main() {
        vDirection = position;
        // Around the eye, whichever eye it is, and behind everything
        gl_Position = (projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0)).xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uFade, uStars;
      varying vec3 vDirection;
      float hash(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      void main() {
        vec3 d = normalize(vDirection);
        float up = max(d.y, 0.0);
        vec3 c = uColor * (0.3 + 0.9 * exp(-up * 5.0));
        // Hung on a ceiling like any other here, just further up
        vec2 p = d.xz / max(d.y, 0.02) * 7.0;
        vec2 id = floor(p + 0.5);
        #ifdef SCATTERED
          float star = 0.0, bright = 1.0;
          // Three skies of them, turned against each other, each star anywhere in its cell
          for (int k = 0; k < 3; k++) {
            float a = 0.7 + float(k) * 1.3, wide = 3.0 + float(k) * 3.1;
            mat2 turn = mat2(cos(a), sin(a), -sin(a), cos(a));
            vec2 q = turn * d.xz / (d.y + 0.35) * wide;
            id = floor(q) + float(k) * 57.0;
            vec2 off = fract(q) - 0.15 - 0.7 * vec2(hash(id), hash(id + 31.0));
            float own = pow(hash(id + 5.0), 6.0);
            float wideAs = max(0.012 * wide / 3.0 * (0.5 + own), length(fwidth(q)) * 0.75);
            star += smoothstep(wideAs, wideAs * 0.2, length(off)) * (0.03 + 2.0 * own) * step(0.35, hash(id + 12.0));
          }
        #else
        // Round, however stretched the ceiling is there, and never under a pixel
        float r = length(d - normalize(vec3(id.x / 7.0, 1.0, id.y / 7.0)));
        float size = max(0.0021, length(fwidth(d)) * 0.8);
        // Most of them are faint enough that it takes a while to see
        float bright = 0.05 + 2.2 * pow(hash(id), 7.0);
        float star = smoothstep(size, size * 0.25, r);
        #endif
        c += uStars * mix(vec3(1.0, 0.9, 0.78), vec3(0.8, 0.9, 1.0), hash(id + 9.0)) * star * bright * smoothstep(0.16, 0.42, d.y);
        gl_FragColor = vec4(c * uFade, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 1;
  return mesh;
}
