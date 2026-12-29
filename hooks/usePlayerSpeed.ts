import { type RefObject, useCallback, useEffect, useState } from "react";

interface SpeedPlayer {
  setSpeed?: (speed: number) => Promise<void>;
}

/**
 * The speed the player page plays at: the one picked in the menu for this item,
 * or the item's own. The phone keeps the page from one episode to the next, with
 * a new engine each time: that one starts at 1x, and takes a speed only once it
 * has loaded.
 */
export const usePlayerSpeed = (
  playerRef: RefObject<SpeedPlayer | null>,
  itemId: string | undefined,
  itemSpeed: number,
) => {
  // Kept here too: a pick for everything is not saved while the server locks
  // the default speed.
  const [picked, setPicked] = useState<{ itemId?: string; speed: number }>();
  const [loads, setLoads] = useState(0);
  const speed = picked && picked.itemId === itemId ? picked.speed : itemSpeed;

  useEffect(() => {
    if (loads > 0) void playerRef.current?.setSpeed?.(speed);
  }, [loads, speed, playerRef]);

  const pickSpeed = useCallback(
    async (newSpeed: number) => {
      setPicked({ itemId, speed: newSpeed });
      // A hold has the engine at another speed than the one shown, so picking
      // the shown one again changes nothing above.
      await playerRef.current?.setSpeed?.(newSpeed);
    },
    [itemId, playerRef],
  );

  const onEngineLoad = useCallback(() => setLoads((count) => count + 1), []);

  return { speed, pickSpeed, onEngineLoad };
};
