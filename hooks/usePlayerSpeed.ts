import { type RefObject, useCallback, useEffect, useState } from "react";

interface SpeedPlayer {
  setSpeed?: (speed: number) => Promise<void>;
}

/**
 * The speed the player page plays at, starting each item at its own. The phone
 * keeps the page from one episode to the next, with a new engine each time: that
 * one starts at 1x, and takes a speed only once it has loaded.
 */
export const usePlayerSpeed = (
  playerRef: RefObject<SpeedPlayer | null>,
  itemSpeed: number,
) => {
  const [speed, setSpeed] = useState(1);
  const [loads, setLoads] = useState(0);

  useEffect(() => {
    setSpeed(itemSpeed);
    if (loads > 0 && itemSpeed !== 1) {
      void playerRef.current?.setSpeed?.(itemSpeed);
    }
  }, [loads, itemSpeed, playerRef]);

  const onEngineLoad = useCallback(() => setLoads((count) => count + 1), []);

  return { speed, setSpeed, onEngineLoad };
};
