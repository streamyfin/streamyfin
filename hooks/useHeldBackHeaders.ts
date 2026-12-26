import { atom, useAtomValue } from "jotai";
import { useMemo } from "react";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import {
  acceptOrigin,
  customHeadersVersionAtom,
  heldBackOrigin,
  INTEGRATION_ADDRESS_KEYS,
  type IntegrationKey,
} from "@/utils/customHeaders";
import { askReadersAgain } from "@/utils/integrationReaders";

/**
 * The origin of an integration's address in force when its headers do not go
 * there: the address came from the plugin or with another account, and nobody
 * agreed to it here.
 */
export const useHeldBackOrigin = (integration: IntegrationKey) =>
  useAtomValue(
    useMemo(
      () =>
        atom((get) => {
          get(customHeadersVersionAtom);
          const settings = get(effectiveSettingsAtom);
          const address = settings[INTEGRATION_ADDRESS_KEYS[integration]];
          return heldBackOrigin(integration, address);
        }),
      [integration],
    ),
  );

/** For the page of an integration's headers. */
export const useHeldBackHeaders = (integration: IntegrationKey) => {
  const queryClient = useNetworkAwareQueryClient();
  const settings = useAtomValue(effectiveSettingsAtom);
  const heldBack = useHeldBackOrigin(integration);
  return {
    /** The address in force, which saving the headers agrees to. */
    address: settings[INTEGRATION_ADDRESS_KEYS[integration]],
    heldBack,
    send: () => {
      if (!heldBack) return;
      acceptOrigin(integration, heldBack);
      // What was refused without them stays refused on the screens mounted.
      askReadersAgain(queryClient, integration);
    },
  };
};
