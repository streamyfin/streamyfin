import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { SEERR_USER_STORAGE_KEY } from "@/constants/Seerr";
import { seerrUserAtom, useSeerr } from "@/hooks/useSeerr";
import { effectiveSettingsAtom, settingsAtom } from "@/utils/atoms/settings";
import { storage } from "@/utils/mmkv";
import { store } from "@/utils/store";

/**
 * Asks Seerr once, at launch, for the rights of the account the app kept from
 * its sign-in: an admin can have given or taken some since. Without an answer
 * the kept ones stay, and nothing is said.
 */
export const useSeerrLaunchPermissions = () => {
  const { seerrApi, seerrUser } = useSeerr();
  // Null until storage loads: until then the address can be the plugin's in
  // place of the user's own.
  const settingsLoaded = useAtomValue(settingsAtom) !== null;
  // A sign-in made since the launch brought its rights with it.
  const [restored] = useState(seerrUser);
  const asked = useRef(false);

  useEffect(() => {
    if (asked.current || !settingsLoaded || !seerrApi) return;
    if (!restored || seerrUser !== restored) return;
    asked.current = true;

    const address = seerrApi.axios.defaults.baseURL;
    seerrApi
      .userPermissions(restored.id)
      .then((permissions) => {
        // The client and every page's queries are built on the account: it
        // changes only when its rights did.
        if (permissions === undefined || permissions === restored.permissions)
          return;
        // Another account or another Seerr since.
        if (store.get(seerrUserAtom) !== restored) return;
        if (store.get(effectiveSettingsAtom).seerrServerUrl !== address) return;
        // A session Seerr ended meanwhile stays ended (clearSeerrStorageData).
        if (!storage.get(SEERR_USER_STORAGE_KEY)) return;
        const account = { ...restored, permissions };
        storage.setAny(SEERR_USER_STORAGE_KEY, account);
        store.set(seerrUserAtom, account);
      })
      // The client's interceptor logged it.
      .catch(() => {});
  }, [settingsLoaded, seerrApi, seerrUser, restored]);
};
