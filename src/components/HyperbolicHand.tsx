import { Suspense, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { XRControllerModel, XRHandModel } from "@react-three/xr";
import { Quaternion, type Group } from "three";
import { torchUniforms } from "../render/honeycombMaterial";
import { HandPrompt } from "./DoorHandle";

const rotation = new Quaternion();

/** Points the light where the right hand points. It's in arm's reach, where any space is flat enough. */
function Held() {
  const grip = useRef<Group>(null);
  useFrame(() => {
    if (!grip.current) return;
    grip.current.updateWorldMatrix(true, false);
    grip.current.getWorldPosition(torchUniforms.uTorchFrom.value);
    torchUniforms.uTorchTo.value.set(0, 0, -1).applyQuaternion(grip.current.getWorldQuaternion(rotation));
  });
  return (
    <>
      <group ref={grip} />
      <HandPrompt />
    </>
  );
}

export function HyperbolicController() {
  return (
    <>
      <Suspense fallback={null}>
        <XRControllerModel />
      </Suspense>
      <Held />
    </>
  );
}

export function HyperbolicHand() {
  return (
    <>
      <Suspense fallback={null}>
        <XRHandModel />
      </Suspense>
      <Held />
    </>
  );
}
