import { useStore } from "jotai";
import { useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Platform } from "react-native";
import { useTVConfirm } from "@/components/tv/settings/useTVConfirm";
import { accountKeyFor } from "@/utils/accountKey";
import { userAtom } from "@/utils/atoms/api";
import {
  acceptOrigin,
  getIntegrationHeaders,
  type IntegrationKey,
  originToAskAbout,
} from "@/utils/customHeaders";
import type { ResolveOptions } from "@/utils/serverUrl/resolve";

/** An address typed, about to be tried. */
export interface AddressTrial {
  readonly typed: string;
  /** Read at the yes: whether the address is still the one to try. */
  readonly stillWanted?: () => boolean;
  readonly proceed: () => void;
}
export type AskBeforeTrial = (trial: AddressTrial) => void;

const SERVICES: Record<IntegrationKey, string> = {
  seerr: "Seerr",
  streamystats: "Streamystats",
  marlin: "Marlin",
};

/**
 * What an integration's address needs to be tried: its custom headers, without
 * which a service behind an access gateway answers 403, and the question that
 * comes before they go to an origin the user has not agreed to.
 */
export function useIntegrationHeaders(integration: IntegrationKey): {
  /** For `ServerUrlField`, `useServerUrlResolver` and `resolveServerUrl`. */
  resolveOptions: Pick<ResolveOptions, "headers">;
  /**
   * Proceeds at once when there is nothing to ask. A no, or an account that
   * changed under the question, sends nothing and never proceeds.
   */
  askBeforeTrial: AskBeforeTrial;
} {
  const { t } = useTranslation();
  const store = useStore();
  const confirmOnTV = useTVConfirm();
  // The phone's question on screen. A press on "Login" ends the typing first,
  // and both ask: one question, which answers the last.
  const open = useRef<{ origin: string; trial: AddressTrial } | null>(null);

  const askBeforeTrial = useCallback(
    (trial: AddressTrial) => {
      const origin = originToAskAbout(integration, trial.typed);
      if (!origin) {
        trial.proceed();
        return;
      }
      const signedIn = () => accountKeyFor(store.get(userAtom));
      const account = signedIn();
      const accept = ({ stillWanted, proceed }: AddressTrial) => {
        if (signedIn() !== account || stillWanted?.() === false) return;
        acceptOrigin(integration, origin);
        proceed();
      };
      const title = t("custom_headers.send_title");
      const question = t("custom_headers.send_question", {
        service: SERVICES[integration],
        address: origin,
      });
      const confirmLabel = t("custom_headers.send");

      if (Platform.isTV) {
        confirmOnTV({
          title,
          sentences: () => [question],
          confirmLabel,
          place: t("home.settings.search.place", {
            page: t("home.settings.settings_title"),
            group: t("home.settings.pages.integrations"),
          }),
          onConfirm: () => accept(trial),
        });
        return;
      }
      if (open.current?.origin === origin) {
        open.current.trial = trial;
        return;
      }
      const asked = { origin, trial };
      open.current = asked;
      const close = () => {
        if (open.current === asked) open.current = null;
      };
      Alert.alert(
        title,
        question,
        [
          { text: t("common.cancel"), style: "cancel", onPress: close },
          {
            text: confirmLabel,
            onPress: () => {
              // A later question took its place.
              if (open.current !== asked) return;
              close();
              accept(asked.trial);
            },
          },
        ],
        // Android closes it when another alert is raised.
        { onDismiss: close },
      );
    },
    [integration, store, t, confirmOnTV],
  );

  // Read as each address is tried: the yes comes after this render.
  const resolveOptions = useMemo(
    () => ({
      headers: (url: string) => getIntegrationHeaders(integration, url),
    }),
    [integration],
  );
  return { resolveOptions, askBeforeTrial };
}
