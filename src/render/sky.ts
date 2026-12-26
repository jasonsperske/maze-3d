import * as THREE from "three";

/** Night, all the way round. The stars are where they are for a reason. */
export function makeSky(color: string, fade: THREE.IUniform<number>): THREE.Mesh {
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: { uColor: { value: new THREE.Color(color) }, uFade: fade },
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
      uniform float uFade;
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
        // Round, however stretched the ceiling is there, and never under a pixel
        float r = length(d - normalize(vec3(id.x / 7.0, 1.0, id.y / 7.0)));
        float size = max(0.0021, length(fwidth(d)) * 0.8);
        // Most of them are faint enough that it takes a while to see
        float bright = 0.05 + 2.2 * pow(hash(id), 7.0);
        float star = smoothstep(size, size * 0.25, r);
        c += mix(vec3(1.0, 0.9, 0.78), vec3(0.8, 0.9, 1.0), hash(id + 9.0)) * star * bright * smoothstep(0.16, 0.42, d.y);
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
