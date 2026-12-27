import { useEffect, useMemo, useState, type ComponentType } from "react";
import { createXRStore } from "@react-three/xr";
import { RightControllerFlashlight, RightHandFlashlight } from "../components/HandFlashlight";

/** The headset, and whether there is one. The right hand can be given something else to hold. */
export function useHeadset(controller: ComponentType = RightControllerFlashlight, hand: ComponentType = RightHandFlashlight) {
  const [vrSupported, setVrSupported] = useState(false);

  // The right hand holds the flashlight; the left keeps its model but drops the
  // pointer rays, since nothing in the maze is clickable.
  const xrStore = useMemo(
    () =>
      createXRStore({
        controller: {
          left: { rayPointer: false, grabPointer: false },
          right: controller,
        },
        hand: {
          left: { rayPointer: false, grabPointer: false, touchPointer: false },
          right: hand,
        },
      }),
    [controller, hand]
  );

  useEffect(() => {
    let cancelled = false;
    const check = () => {
      navigator.xr
        ?.isSessionSupported("immersive-vr")
        .then((supported) => {
          if (!cancelled) setVrSupported(supported);
        })
        .catch(() => {});
    };
    check();
    // On localhost the library installs an emulated headset asynchronously;
    // ask again once it lands so the button shows up without a reload.
    const unsubscribe = xrStore.subscribe((state, prev) => {
      if (state.emulator !== prev.emulator) check();
    });
    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [xrStore]);

  return { xrStore, vrSupported };
}
