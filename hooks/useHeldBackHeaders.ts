import { atom, useAtomValue, useSetAtom } from "jotai";
import { useMemo } from "react";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { endErasedSeerrSessionAtom } from "@/hooks/useSeerr";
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
  const endErasedSeerrSession = useSetAtom(endErasedSeerrSessionAtom);
  return {
    /** The address in force, which saving the headers agrees to. */
    address: settings[INTEGRATION_ADDRESS_KEYS[integration]],
    heldBack,
    send: () => {
      if (!heldBack) return;
      acceptOrigin(integration, heldBack);
      // A gateway refused Seerr without them, which erased its session.
      if (integration === "seerr") endErasedSeerrSession();
      // What was refused without them stays refused on the screens mounted.
      // Asked once they have rendered: Seerr's client holds the headers of its
      // last render, and one more refusal would erase the session.
      setTimeout(() => askReadersAgain(queryClient, integration), 0);
    },
  };
};
