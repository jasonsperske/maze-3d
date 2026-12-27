import { useCallback, useEffect, useState } from "react";
import { type XRStore } from "@react-three/xr";

const BUTTON = {
  marginTop: "10px",
  marginRight: "10px",
  padding: "8px 16px",
  backgroundColor: "#333",
  color: "white",
  border: "1px solid #555",
  borderRadius: "4px",
  cursor: "pointer",
};

interface InstructionsProps {
  /** For levels as white as the text. */
  ink?: boolean;
  /** There are corners with no light. */
  dark?: boolean;
  /** Only if there's a headset to go with it. */
  xrStore?: XRStore;
}

/** What the keys do. It gets out of the way while the mouse is captured. */
export function Instructions({ ink, dark, xrStore }: InstructionsProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  useEffect(() => {
    const update = () => setIsPlaying(document.pointerLockElement === document.body);
    document.addEventListener("pointerlockchange", update);
    return () => document.removeEventListener("pointerlockchange", update);
  }, []);

  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen();
      setIsFullscreen(false);
    }
  }, []);

  return (
    <div
      style={{
        position: "absolute",
        top: "20px",
        left: "20px",
        color: ink ? "#2a2c36" : "white",
        fontFamily: "Arial, sans-serif",
        fontSize: "14px",
        zIndex: 100,
        textShadow: ink ? "none" : "0 1px 4px rgba(0, 0, 0, 0.8)",
        opacity: isPlaying ? 0 : 0.85,
        transition: "opacity 0.6s",
      }}
    >
      <div>Use WASD or arrow keys to move</div>
      <div>Click to enable mouse look</div>
      <div>E opens the door in front of you</div>
      <div>F switches the flashlight{dark ? ". Some corners have no light" : ""}</div>
      {xrStore && (
        <div>Left stick moves, right stick turns, flashlight in your right hand. Either trigger opens a door, and the right one switches the light</div>
      )}
      <button onClick={toggleFullscreen} style={BUTTON}>
        {isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
      </button>
      {xrStore && (
        <button onClick={() => xrStore.enterVR()} style={BUTTON}>
          Enter VR
        </button>
      )}
    </div>
  );
}
