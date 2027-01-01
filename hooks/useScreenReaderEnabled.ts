import { useEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

/** Whether VoiceOver or TalkBack is on, followed as it is turned on and off. */
export const useScreenReaderEnabled = () => {
  const [enabled, setEnabled] = useState(false);

  useEffect(() => {
    // A change heard while the first read is on its way is newer than it.
    let changed = false;
    const subscription = AccessibilityInfo.addEventListener(
      "screenReaderChanged",
      (next) => {
        changed = true;
        setEnabled(next);
      },
    );
    AccessibilityInfo.isScreenReaderEnabled().then((current) => {
      if (!changed) setEnabled(current);
    });
    return () => {
      changed = true;
      subscription.remove();
    };
  }, []);

  return enabled;
};
