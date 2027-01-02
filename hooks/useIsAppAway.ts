import { useEffect, useState } from "react";
import { AppState } from "react-native";

// "inactive" comes first on Apple platforms, "unknown" is an app starting.
const isAway = (state?: string | null) =>
  state === "inactive" || state === "background";

/** Whether the viewer has left the app, or something of the system covers it. */
export function useIsAppAway() {
  const [away, setAway] = useState(() => isAway(AppState.currentState));

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setAway(isAway(state)),
    );
    // A change can land between render and this subscription.
    setAway(isAway(AppState.currentState));
    return () => subscription.remove();
  }, []);

  return away;
}
