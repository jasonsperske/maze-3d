import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useXR } from "@react-three/xr";
import * as THREE from "three";
import { doorInReach, onDoorInReach, openDoor, withdrawDoor } from "../utils/doorPrompt";

const useDoorInReach = () => useSyncExternalStore(onDoorInReach, doorInReach);

/** Opens doors: E on a keyboard, either trigger (or a pinch) in a headset. Away from doors the right one is the flashlight's switch. */
export function DoorHandle({ toggle }: { toggle: () => void }) {
  const session = useXR((xr) => xr.session);
  const near = useDoorInReach();

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.code === "KeyE" && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey) openDoor();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
  useEffect(() => withdrawDoor, []);

  useEffect(() => {
    const handleSelect = (event: XRInputSourceEvent) => {
      if (!openDoor() && event.inputSource.handedness === "right") toggle();
    };
    session?.addEventListener("select", handleSelect);
    return () => session?.removeEventListener("select", handleSelect);
  }, [session, toggle]);

  // A tap on both hands on coming up to one
  useEffect(() => {
    if (!near) return;
    for (const { gamepad } of session?.inputSources ?? []) gamepad?.hapticActuators?.[0]?.pulse?.(0.35, 40);
  }, [near, session]);
  return null;
}

/** On the page, for somebody at a screen. */
export function DoorPrompt() {
  const near = useDoorInReach();
  return (
    <div
      aria-live="polite"
      style={{
        position: "absolute", left: "50%", bottom: "16%", transform: "translateX(-50%)", zIndex: 100, pointerEvents: "none",
        color: "white", background: "rgba(0, 0, 0, 0.55)", padding: "7px 14px 7px 8px", borderRadius: "5px",
        fontFamily: "Arial, sans-serif", fontSize: "15px", opacity: near ? 1 : 0, transition: "opacity 0.15s",
      }}
    >
      {near && (
        <>
          <kbd style={{ display: "inline-block", border: "1px solid #bbb", borderRadius: "4px", padding: "1px 8px", marginRight: "9px", fontFamily: "inherit" }}>E</kbd>
          Open the door
        </>
      )}
    </div>
  );
}

/** Over the hand, for somebody in a headset. */
export function HandPrompt() {
  const near = useDoorInReach();
  const sign = useMemo(() => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [512, 96];
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
    ctx.fillRect(0, 0, 512, 96);
    ctx.fillStyle = "#ffffff";
    ctx.font = "42px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Trigger: open the door", 256, 50);
    const map = new THREE.CanvasTexture(canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    return new THREE.Mesh(
      new THREE.PlaneGeometry(0.16, 0.03),
      new THREE.MeshBasicMaterial({ map, transparent: true, toneMapped: false, fog: false })
    );
  }, []);
  useEffect(() => () => {
    sign.geometry.dispose();
    sign.material.map?.dispose();
    sign.material.dispose();
  }, [sign]);
  return <primitive object={sign} visible={near} position={[0, 0.075, -0.03]} rotation={[-0.6, 0, 0]} dispose={null} />;
}
