import { useCallback, useEffect, useRef, useState } from "react";
import { SPOKEN_PAUSE_DELAY_MS } from "@/constants/MiniPlayer";

/**
 * Whether the play button is named after something playing. TalkBack reads the
 * name again when it changes under its cursor, and its voice pauses a book: a
 * name that followed that pause was read again, and the book never moved on.
 * So a pause changes it at once when asked for on the button (`pauseAsked`),
 * and once it has lasted otherwise. Twin: spokenPlaying in PlayerViewModel.kt.
 */
export const useSpokenPlaying = (isPlaying: boolean) => {
  const [spoken, setSpoken] = useState(isPlaying);
  const asked = useRef(false);

  useEffect(() => {
    if (isPlaying === spoken) {
      asked.current = false;
      return;
    }
    if (isPlaying && !asked.current) {
      setSpoken(true);
      return;
    }
    // Also ends a pause asked for and refused: what plays on is named again.
    const timer = setTimeout(() => setSpoken(isPlaying), SPOKEN_PAUSE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [isPlaying, spoken]);

  const pauseAsked = useCallback(() => {
    asked.current = true;
    setSpoken(false);
  }, []);

  return { spoken, pauseAsked };
};
