import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { syncReceiverChannel } from "@/utils/cast/receiverChannel";

/**
 * Keeps the native copy of the Cast receiver channel on the setting in force, the admin's lock included: the
 * native side reads that copy at launch, before any JS runs. The only writer of the copy; renders nothing.
 */
export const CastReceiverChannelSync: React.FC = () => {
  // The atoms rather than useSettings, which would load the settings itself: this waits for them.
  const loaded = useAtomValue(settingsAtom) !== null;
  const chosen = useAtomValue(effectiveSettingsAtom).castReceiverChannel;

  // Not before the settings load: the defaults would clear a stored choice for a moment, and on Android
  // switching receivers ends the cast in progress.
  useEffect(() => {
    if (!loaded) return;
    void syncReceiverChannel(chosen);
  }, [loaded, chosen]);

  return null;
};
