import * as THREE from "three";

/** The light somebody is carrying, in metres from where they are. */
export const torchUniforms = {
  uTorch: { value: 0 },
  uTorchFrom: { value: new THREE.Vector3() },
  uTorchTo: { value: new THREE.Vector3(0, 0, -1) },
};

// Where things are is kept as a point on the sheet x² + y² + z² − w² = −1, or anything in
// line with one: scaling it changes nothing, which is why straight edges stay straight and
// everything inside a triangle can be interpolated as it always is.
const SPACE = /* glsl */ `
  /* The world from \`e\` metres away, without turning */
  vec4 from(vec4 p, vec3 e) {
    float d = length(e) / uScale;
    if (d < 1e-6) return p;
    vec3 u = normalize(e);
    float c = cosh(d), s = sinh(d), along = dot(p.xyz, u);
    return vec4(p.xyz + u * ((c - 1.0) * along - s * p.w), c * p.w - s * along);
  }
`;

const VERTEX = /* glsl */ `
  attribute vec2 aAt;
  attribute vec2 aHalf;
  attribute vec4 aNear;
  attribute vec3 aInk;
  uniform float uScale;
  varying vec2 vAt;
  varying vec2 vHalf;
  varying vec4 vNear;
  varying vec3 vInk;
  varying vec4 vWhere;
  ${SPACE}
  void main() {
    vAt = aAt; vHalf = aHalf; vNear = aNear; vInk = aInk;
    // modelMatrix is not a matrix three would recognise: see lorentz.ts
    vWhere = modelMatrix * vec4(position, 1.0);
    mat3 look = mat3(viewMatrix);
    vec4 p = from(vWhere, -(transpose(look) * viewMatrix[3].xyz));
    gl_Position = projectionMatrix * vec4(look * p.xyz * uScale, p.w);
  }
`;

const FRAGMENT = /* glsl */ `
  uniform float uScale;
  uniform vec3 uFog;
  uniform float uFogDensity;
  uniform float uAlpha;
  uniform float uTorch;
  uniform vec3 uTorchFrom;
  uniform vec3 uTorchTo;
  #ifdef MARKS
    uniform sampler2D uMarks;
  #endif
  varying vec2 vAt;
  varying vec2 vHalf;
  varying vec4 vNear;
  varying vec3 vInk; // tone, colour, how much is drawn on it
  varying vec4 vWhere;
  ${SPACE}
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float line(float d, float wide, float px) { return clamp((wide - d) / px + 0.5, 0.0, 1.0) * min(1.0, 2.0 * wide / px); }
  void main() {
    float px = max(length(fwidth(vAt)), 1e-5);
    float away = acosh(max(1.0, vWhere.w / sqrt(max(1e-9, vWhere.w * vWhere.w - dot(vWhere.xyz, vWhere.xyz))))) * uScale;
    float tone = vInk.x;

    // Corners gather shade. How much, by which sides have something standing on them.
    if (dot(vNear, vNear) > 0.0) {
      vec4 d = max(vec4(0.0), vec4(vHalf.x - vAt.x, vHalf.x + vAt.x, vHalf.y - vAt.y, vHalf.y + vAt.y));
      vec4 shade = 1.0 - vNear * (0.42 * exp(-d * 1.1) + 0.2 * exp(-d * 6.0));
      tone *= shade.x * shade.y * shade.z * shade.w;
      // Flagstones, and plaster that has been there a while
      vec2 slab = abs(fract(vAt / 0.74 + 0.5) - 0.5) * 0.74;
      tone *= 1.0 - 0.17 * vInk.z * max(line(slab.x, 0.006, px), line(slab.y, 0.006, px));
      tone *= 0.93 + 0.12 * noise(vAt * 1.7) * noise(vAt * 0.6 + 9.0) * 2.0;
    }

    // Crayon on stone: hatching where it's dark, and the grain of the paper everywhere
    float dark = 1.0 - clamp(tone, 0.0, 1.0);
    float fine = clamp(1.5 - px * 130.0, 0.0, 1.0);
    // No two strokes the same weight, and none of them quite straight
    vec2 slant = vec2(vAt.x * 0.8 + vAt.y * 0.6, vAt.y * 0.8 - vAt.x * 0.6);
    float wander = noise(slant * vec2(1.3, 9.0)) * 1.6;
    float stroke = abs(fract(slant.y * 62.0 + wander) - 0.5) * 2.0 * (0.4 + 0.9 * noise(slant * vec2(7.0, 62.0)));
    float cross_ = abs(fract(slant.x * 62.0 + wander) - 0.5) * 2.0 * (0.4 + 0.9 * noise(slant * vec2(62.0, 7.0)));
    tone += fine * ((stroke - 0.42) * 0.17 * smoothstep(0.22, 0.6, dark) + (cross_ - 0.42) * 0.15 * smoothstep(0.5, 0.8, dark));
    float grain = noise(vAt * 170.0) * 0.5 + noise(vAt * 71.0) * 0.5 - 0.5;
    tone += grain * 0.34 * clamp(1.4 - px * 90.0, 0.0, 1.0) * (0.3 + dark);

    // Every edge gone over with a pen
    if (vHalf.x > 0.0) {
      vec2 edge = vHalf - abs(vAt);
      tone *= 1.0 - 0.6 * line(min(edge.x, edge.y), 0.011, px);
    }
    #ifdef MARKS
      vec4 mark = texture2D(uMarks, vAt / 3.0 + 0.5);
      if (mark.a < 0.03) discard;
      vec3 colour = vec3(0.8, 0.77, 0.68);
      float alpha = mark.a;
    #else
      tone = clamp(tone, 0.0, 1.0);
      vec3 colour = mix(vec3(0.022, 0.02, 0.019), vec3(0.8, 0.765, 0.675), tone * tone * 0.75 + tone * 0.25);
      colour = mix(colour, colour * vec3(1.0, 0.52, 0.25) * 0.8, vInk.y);
      float alpha = uAlpha;
    #endif

    if (uTorch > 0.0) {
      vec4 p = from(vWhere, uTorchFrom);
      float r = asinh(length(p.xyz) / sqrt(max(1e-9, p.w * p.w - dot(p.xyz, p.xyz)))) * uScale;
      float beam = smoothstep(0.86, 0.97, dot(normalize(p.xyz), uTorchTo));
      colour *= 1.0 + uTorch * beam * 2.2 * exp(-r * 0.09);
    }
    colour = mix(uFog, colour, exp(-pow(away * uFogDensity, 2.0)));
    gl_FragColor = vec4(colour, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function makeHoneycombMaterial(scale: number, fog: { color: string; density: number }, marks?: THREE.Texture, alpha = 1): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERTEX,
    fragmentShader: FRAGMENT,
    defines: marks ? { MARKS: "" } : {},
    transparent: !!marks || alpha < 1,
    depthWrite: alpha === 1,
    uniforms: {
      ...torchUniforms,
      uScale: { value: scale },
      uAlpha: { value: alpha },
      uFog: { value: new THREE.Color(fog.color) },
      uFogDensity: { value: fog.density },
      ...(marks ? { uMarks: { value: marks } } : {}),
    },
  });
}
