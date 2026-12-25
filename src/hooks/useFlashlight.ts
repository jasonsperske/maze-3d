import { createContext, useContext } from "react";
import { type MazeLayout } from "../render/mazeLayout";

/**
 * What the flashlight needs to know about the game: its brightness (mirroring
 * MazeGame's `letThereBeLight` state) and the walls it is shining at.
 *
 * The XR controller and hand implementations are rendered through a portal that
 * @react-three/xr owns, so they can't be handed props — but React context still
 * crosses the portal, which is how this reaches the beam.
 */
export interface FlashlightSettings {
  intensity: number;
  layout: MazeLayout;
  bounceColor: string;
  spill: number;
  /** The switch: off, or back to how bright it last was. */
  toggle: () => void;
}

export const FlashlightContext = createContext<FlashlightSettings | null>(null);

export function useFlashlight(): FlashlightSettings {
  const settings = useContext(FlashlightContext);
  if (!settings) throw new Error("useFlashlight must be used inside a FlashlightContext");
  return settings;
}
