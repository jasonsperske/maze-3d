import { useEffect, useMemo, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import * as THREE from "three";

/**
 * Darkness over everything, drawn in the scene rather than the page so that it
 * also covers both eyes of a headset.
 */
export function ScreenFade({ amount }: { amount: RefObject<number> }) {
  const mesh = useMemo(() => {
    const material = new THREE.ShaderMaterial({
      vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
      fragmentShader: "uniform float uAmount; void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, uAmount); }",
      uniforms: { uAmount: { value: 0 } },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material);
    m.frustumCulled = false;
    m.renderOrder = 1000;
    m.raycast = () => {};
    return m;
  }, []);
  useEffect(() => () => {
    mesh.geometry.dispose();
    (mesh.material as THREE.Material).dispose();
  }, [mesh]);

  useFrame(() => {
    mesh.visible = amount.current > 0.001;
    (mesh.material as THREE.ShaderMaterial).uniforms.uAmount.value = amount.current;
  });
  return <primitive object={mesh} dispose={null} />;
}
