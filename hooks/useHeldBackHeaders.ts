import { atom, useAtomValue } from "jotai";
import { useMemo } from "react";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import {
  acceptOrigin,
  customHeadersVersionAtom,
  heldBackOrigin,
  INTEGRATION_ADDRESS_KEYS,
  type IntegrationKey,
} from "@/utils/customHeaders";

/** The address an integration's headers are set for, and whether they go there. */
export const useHeldBackHeaders = (integration: IntegrationKey) => {
  const key = INTEGRATION_ADDRESS_KEYS[integration];
  const address = useAtomValue(effectiveSettingsAtom)[key];
  const heldBackAtom = useMemo(
    () =>
      atom((get) => {
        get(customHeadersVersionAtom);
        return heldBackOrigin(integration, get(effectiveSettingsAtom)[key]);
      }),
    [integration, key],
  );
  const heldBack = useAtomValue(heldBackAtom);
  return {
    address,
    /**
     * The origin the headers do not go to: the address came from the plugin or
     * with another account, and nobody agreed to it here.
     */
    heldBack,
    send: () => {
      if (heldBack) acceptOrigin(integration, heldBack);
    },
  };
};
