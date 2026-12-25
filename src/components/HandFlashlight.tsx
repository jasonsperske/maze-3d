import { Suspense, useCallback, useEffect, useRef } from "react";
import { createPortal, useThree } from "@react-three/fiber";
import { XRControllerModel, XRHandModel, useXR } from "@react-three/xr";
import { type Group, Quaternion, Vector3 } from "three";
import { useFlashlight } from "../hooks/useFlashlight";
import { FlashlightBeam } from "./FlashlightBeam";

const handRotation = new Quaternion();

/**
 * The flashlight held in the right hand: aimed down -Z of whatever space its
 * parent provides, so the light goes where the player points it rather than
 * where they happen to be looking. The trigger (or a pinch) is the switch.
 */
function HeldFlashlight() {
  const grip = useRef<Group>(null);
  const scene = useThree((s) => s.scene);
  const { toggle } = useFlashlight();
  const session = useXR((xr) => xr.session);
  useEffect(() => {
    const handleSelect = (event: XRInputSourceEvent) => {
      if (event.inputSource.handedness === "right") toggle();
    };
    session?.addEventListener("select", handleSelect);
    return () => session?.removeEventListener("select", handleSelect);
  }, [session, toggle]);
  const aim = useCallback((position: Vector3, direction: Vector3) => {
    if (!grip.current) return;
    grip.current.updateWorldMatrix(true, false);
    grip.current.getWorldPosition(position);
    direction.set(0, 0, -1).applyQuaternion(grip.current.getWorldQuaternion(handRotation));
  }, []);

  return (
    <>
      <group ref={grip} />
      {/* The beam works in world space, so it can't live under the hand. */}
      {createPortal(<FlashlightBeam aim={aim} shadowSize={512} />, scene)}
    </>
  );
}

/** Right-hand controller: the usual model, plus the flashlight it's holding. */
export function RightControllerFlashlight() {
  return (
    <>
      {/* The model is fetched from the WebXR input-profiles CDN. It shares a
          Suspense boundary with whatever sits beside it, so a slow (or failed)
          fetch would otherwise take the flashlight down with it — leaving the
          player in a pitch-dark maze holding nothing. Give it its own. */}
      <Suspense fallback={null}>
        <XRControllerModel />
      </Suspense>
      <HeldFlashlight />
    </>
  );
}

/** Same, for headsets running hand tracking instead of controllers. */
export function RightHandFlashlight() {
  return (
    <>
      <Suspense fallback={null}>
        <XRHandModel />
      </Suspense>
      <HeldFlashlight />
    </>
  );
}
