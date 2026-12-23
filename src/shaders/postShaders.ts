export const FULLSCREEN_VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

// 13-tap-style downsample from five bilinear reads. The first level is weighted
// by brightness so single hot pixels don't shimmer.
export const BLOOM_DOWN = /* glsl */ `
  uniform sampler2D uSource;
  uniform vec2 uTexel;
  uniform float uFirst;
  varying vec2 vUv;

  vec4 tap(vec2 o) {
    vec3 c = min(texture2D(uSource, vUv + o * uTexel).rgb, vec3(24.0));
    float w = mix(1.0, 1.0 / (1.0 + max(c.r, max(c.g, c.b))), uFirst);
    return vec4(c * w, w);
  }
  void main() {
    vec4 s = tap(vec2(0.0)) * 2.0 + tap(vec2(-1.0, -1.0)) + tap(vec2(1.0, -1.0)) + tap(vec2(-1.0, 1.0)) + tap(vec2(1.0, 1.0));
    gl_FragColor = vec4(s.rgb / s.a, 1.0);
  }
`;

export const BLOOM_UP = /* glsl */ `
  uniform sampler2D uSource;
  uniform vec2 uTexel;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(uSource, vUv).rgb * 2.0;
    c += texture2D(uSource, vUv + vec2(-1.0, 0.0) * uTexel).rgb + texture2D(uSource, vUv + vec2(1.0, 0.0) * uTexel).rgb;
    c += texture2D(uSource, vUv + vec2(0.0, -1.0) * uTexel).rgb + texture2D(uSource, vUv + vec2(0.0, 1.0) * uTexel).rgb;
    gl_FragColor = vec4(c / 6.0, 1.0);
  }
`;

// uAmount is the look's strength: grain amplitude for film, distortion for VHS.
export const FINAL_FRAGMENT = /* glsl */ `
  uniform sampler2D uScene;
  uniform sampler2D uBloom;
  uniform float uBloomAmount;
  uniform float uExposure;
  uniform float uTime;
  uniform float uAmount;
  uniform float uAspect;
  varying vec2 vUv;

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  // ACES fit (Stephen Hill)
  vec3 filmic(vec3 c) {
    c = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * c;
    c = (c * (c + 0.0245786) - 0.000090537) / (c * (0.983729 * c + 0.4329510) + 0.238081);
    return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * c, 0.0, 1.0);
  }

  vec3 encode(vec3 c) {
    return mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, step(c, vec3(0.0031308)));
  }

  vec3 lens(vec2 uv, vec2 spread) {
    vec3 c;
    c.r = texture2D(uScene, uv - spread).r;
    c.g = texture2D(uScene, uv).g;
    c.b = texture2D(uScene, uv + spread).b;
    vec3 halo = texture2D(uBloom, uv).rgb;
    // The bloom chain sums one contribution per level
    return c + halo * uBloomAmount;
  }

  void main() {
    vec2 uv = vUv;
    vec2 off = uv - 0.5;
    float edge = dot(off, off);
    vec2 pixel = gl_FragCoord.xy;
    vec3 color;

    #ifdef LOOK_VHS
      // Rolling horizontal warp, plus the occasional hard tear
      uv.x += (sin(uv.y * 8.0 + uTime * 1.2) * 0.0015 + sin(uv.y * 23.0 - uTime * 0.7) * 0.0008) * uAmount;
      float line = floor(vUv.y * 480.0);
      uv.x += (hash(vec2(line, floor(uTime * 30.0))) - 0.5) * 0.0011 * (0.35 + uAmount);
      float tear = abs(uv.y - fract(uTime * 0.3));
      uv.x += smoothstep(0.012, 0.0, tear) * sin(uTime * 10.0) * 0.012 * uAmount;
      // Head-switching noise along the bottom edge
      float head = smoothstep(0.022, 0.0, vUv.y);
      uv.x += head * (0.02 + 0.03 * hash(vec2(line, floor(uTime * 24.0))));

      float shift = 0.0011 + (0.0018 + sin(uTime * 0.5) * 0.0008) * uAmount;
      color = lens(uv, vec2(shift, 0.0) + off * edge * 0.006);
      // Tape keeps brightness sharp and smears colour sideways
      vec3 smear = texture2D(uScene, uv + vec2(0.004, 0.0)).rgb + texture2D(uScene, uv + vec2(0.0075, 0.0)).rgb
                 + texture2D(uScene, uv - vec2(0.0025, 0.0)).rgb;
      smear /= 3.0;
      const vec3 Y = vec3(0.299, 0.587, 0.114);
      color = max(vec3(0.0), dot(color, Y) + (smear - dot(smear, Y)) * 0.75 + (color - dot(color, Y)) * 0.25);
    #else
      color = lens(uv, off * edge * 0.0065);
    #endif

    color *= uExposure;
    float falloff = 1.0 / (1.0 + edge * edge * 5.5);
    color *= falloff * falloff;
    color = encode(filmic(color));

    float luma = dot(color, vec3(0.299, 0.587, 0.114));

    #ifdef LOOK_FILM
      // Cool shadows, faded warm highlights, blacks that never quite close
      color = mix(vec3(luma), color, 0.86);
      color *= mix(vec3(0.93, 1.0, 0.97), vec3(1.02, 1.0, 0.94), smoothstep(0.0, 0.6, luma));
      color = color * 0.975 + vec3(0.010, 0.013, 0.012);
    #endif

    #ifdef LOOK_VHS
      color = mix(vec3(luma), color, 0.9) * vec3(1.05, 0.99, 0.97);
      // 480 visible lines: a gentle ripple, strongest in the mid-tones
      color *= 1.0 - 0.085 * (0.5 + 0.5 * sin(vUv.y * 480.0 * 6.2831853)) * (1.0 - luma * 0.5);
      vec2 cell = floor(vec2(vUv.x * 480.0 * uAspect * 0.5, vUv.y * 480.0));
      float snow = hash(cell + floor(uTime * 30.0) * 13.7);
      color += (snow - 0.5) * (0.028 + 0.05 * uAmount);
      color += step(0.9992, hash(cell * vec2(0.13, 1.0) + floor(uTime * 24.0) * 7.1)) * 0.22 * uAmount;
      color += smoothstep(0.022, 0.0, vUv.y) * (snow - 0.35) * 0.35;
      color = color * 0.965 + vec3(0.013, 0.010, 0.014);
    #endif

    #ifdef LOOK_FILM
      // Grain clumps over about a pixel and a half and lives in the shadows
      float t = floor(uTime * 24.0);
      float grain = hash(pixel + t * 5.31) * 0.6 + hash(floor(pixel * 0.62) + t * 9.7) * 0.4;
      color += (grain - 0.5) * uAmount * 1.6 * (1.0 - luma * 0.75);
    #endif

    // Dither below one 8-bit step: without it, dark gradients band visibly
    color += (hash(pixel + fract(uTime) * 61.0) + hash(pixel + 17.0 + fract(uTime) * 37.0) - 1.0) / 255.0;
    gl_FragColor = vec4(color, 1.0);
  }
`;
