import { useCallback, useEffect, useRef } from "react";
import { useThree } from "@react-three/fiber";
import { MathUtils, Vector3 } from "three";
import { FlashlightBeam } from "./FlashlightBeam";

// Held low and to the right, so the beam throws shadows the eye can see.
const HOLD = new Vector3(0.24, -0.26, -0.1);

/** Desktop flashlight: follows the cursor, or the view while the mouse is captured. */
export function Flashlight() {
  const { camera, gl } = useThree();
  const isPointerLocked = useRef(false);
  const cursorDirection = useRef(new Vector3(0, 0, -1)); // camera space
  const smoothed = useRef<Vector3 | null>(null);
  const time = useRef(0);

  useEffect(() => {
    const handlePointerLockChange = () => {
      isPointerLocked.current = document.pointerLockElement === document.body;
    };
    const handleMouseMove = (event: MouseEvent) => {
      if (isPointerLocked.current) return;
      cursorDirection.current
        .set(
          (event.clientX / window.innerWidth) * 2 - 1,
          -(event.clientY / window.innerHeight) * 2 + 1,
          0.5
        )
        .applyMatrix4(camera.projectionMatrixInverse)
        .normalize();
    };

    document.addEventListener("pointerlockchange", handlePointerLockChange);
    gl.domElement.addEventListener("mousemove", handleMouseMove);
    return () => {
      document.removeEventListener("pointerlockchange", handlePointerLockChange);
      gl.domElement.removeEventListener("mousemove", handleMouseMove);
    };
  }, [camera, gl]);

  const aim = useCallback(
    (position: Vector3, direction: Vector3, delta: number) => {
      time.current += delta;
      position.copy(HOLD).applyQuaternion(camera.quaternion).add(camera.position);

      if (isPointerLocked.current) camera.getWorldDirection(direction);
      else direction.copy(cursorDirection.current).applyQuaternion(camera.quaternion);

      // Converge on what the eye is looking at rather than running parallel to it
      direction.multiplyScalar(6).add(camera.position).sub(position).normalize();

      // The wrist trails the eyes a little, and is never perfectly still
      if (!smoothed.current) smoothed.current = direction.clone();
      smoothed.current.lerp(direction, 1 - Math.exp(-MathUtils.clamp(delta, 0, 0.1) * 14)).normalize();
      direction.copy(smoothed.current);
      direction.x += Math.sin(time.current * 1.3) * 0.0035;
      direction.y += Math.sin(time.current * 1.9 + 1) * 0.0045;
      direction.normalize();
    },
    [camera]
  );

  return <FlashlightBeam aim={aim} />;
}
