import * as THREE from "three";

/** Where the flashlight is right now, for shaders that react to the beam. */
export const flashlightUniforms = {
  uBeamPosition: { value: new THREE.Vector3() },
  uBeamDirection: { value: new THREE.Vector3(0, 0, -1) },
  uBeam: { value: new THREE.Vector2(0, 0.9) }, // intensity, cos(outer angle)
};
