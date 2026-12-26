/** What the phone's and the TV's page of integrations both do. */
import { useAtomValue, useStore } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner-native";
import { useIntegrationHeaders } from "@/hooks/useIntegrationHeaders";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import {
  type ServerUrlResolverState,
  useServerUrlResolver,
} from "@/hooks/useServerUrlResolver";
import { accountKeyFor } from "@/utils/accountKey";
import { addressSavesAtom } from "@/utils/atoms/addressSaves";
import { userAtom } from "@/utils/atoms/api";
import { effectiveSettingsAtom, useSettings } from "@/utils/atoms/settings";
import { reachabilityProbe } from "@/utils/serverUrl/probes/reachability";

/** The setting that holds an integration's address, the search engine it is, and the families of queries that read it. */
const URLS = {
  streamystats: {
    key: "streamyStatsServerUrl",
    engine: "Streamystats",
    readers: ["search", "streamystats"],
  },
  marlin: { key: "marlinServerUrl", engine: "Marlin", readers: ["search"] },
} as const;
export type UrlIntegration = keyof typeof URLS;

/**
 * An integration's address, written as its server answers: the scheme and
 * port that reached it. Typed while the server is down, it is written as
 * typed, without its last slash. What the resolver found shows by the row.
 * Written once, after the answer, even with the page left by then: the address
 * as typed may lack its scheme, and every query that reads it would run twice.
 * Emptied, the address of the engine in use takes the searches back to Jellyfin.
 */
export const useIntegrationAddress = (
  integration: UrlIntegration,
  {
    value,
    onChange,
  }: {
    readonly value: string | undefined;
    /** Writes through the row, which a lock refuses. */
    readonly onChange: (address: string) => void;
  },
): {
  /** What the row shows: the address typed until its server answers. */
  readonly value: string | undefined;
  readonly write: (typed: string) => void;
  /** What the server answered of the address shown, or null. */
  readonly answer: ServerUrlResolverState | null;
} => {
  const store = useStore();
  const { updateSettings } = useSettings();
  const queryClient = useNetworkAwareQueryClient();
  // Without the integration's headers, a server behind a gateway answers 403.
  const { resolveOptions, askBeforeTrial } = useIntegrationHeaders(integration);
  const resolver = useServerUrlResolver(
    reachabilityProbe,
    resolveOptions,
    true,
  );
  const { key, engine } = URLS[integration];
  const lastSave = useAtomValue(addressSavesAtom)[key];
  // The address typed, shown until the one that answers replaces it, or until
  // the setting changes under it: Streamystats turned off, a lock, a reset.
  const [resolving, setResolving] = useState<{
    readonly save: symbol;
    readonly typed: string;
    readonly over: string | undefined;
  } | null>(null);
  const overtaken =
    resolving !== null &&
    (resolving.over !== value || resolving.save !== lastSave);
  // The address the last answer is about: a reset can bring another one.
  const [answered, setAnswered] = useState<string>();
  const answersForValue = resolving ? !overtaken : value === answered;
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const writeAddress = (address: string) => {
    onChange(address);
    // Read after the write, which a lock on the address refuses.
    const inForce = store.get(effectiveSettingsAtom);
    if (!inForce[key] && inForce.searchEngine === engine) {
      updateSettings({ searchEngine: "Jellyfin" });
    }
    // The page asks its readers again itself, while it is there.
    if (!left.current) return;
    // Once the screens still mounted have rendered with the address: a query
    // asked again before that reads the one its last render held.
    setTimeout(() => {
      for (const family of URLS[integration].readers) {
        queryClient.invalidateQueries({ queryKey: [family] });
      }
    }, 0);
  };

  const write = (typed: string) => {
    const save = Symbol(integration);
    store.set(addressSavesAtom, (saves) => ({ ...saves, [key]: save }));
    const raw = typed.trim();
    if (!raw) {
      resolver.reset();
      setResolving(null);
      writeAddress("");
      return;
    }
    // Read from the store, not this render: the page can be gone at the answer.
    const inForce = () => store.get(effectiveSettingsAtom)[key];
    const before = inForce();
    const signedIn = () => accountKeyFor(store.get(userAtom));
    const account = signedIn();
    // A newer address was saved, here or on the page opened again: it writes.
    // Or a reset dropped this one.
    const superseded = () => store.get(addressSavesAtom)[key] !== save;
    // Another account is in: it did not type this address, which would be sent
    // that account's token.
    const moved = () => inForce() !== before || signedIn() !== account;

    const resolveAndWrite = async () => {
      setResolving({ save, typed, over: value });
      const result = await resolver.resolve(raw);
      if (superseded()) return;
      setResolving(null);
      if (moved()) {
        resolver.reset();
        return;
      }
      const address = result.ok ? result.url : raw.replace(/\/$/, "");
      setAnswered(address);
      writeAddress(address);
    };
    // Until the yes, the row shows the address that stays on a no.
    askBeforeTrial({
      typed: raw,
      stillWanted: () => !superseded() && !moved(),
      proceed: resolveAndWrite,
    });
  };

  return {
    value: resolving && !overtaken ? resolving.typed : value,
    write,
    answer: answersForValue ? resolver : null,
  };
};

/** Asks the queries of a family again once what they read has changed. */
const useAskAgainWhenChanged = (family: string, read: readonly unknown[]) => {
  const queryClient = useNetworkAwareQueryClient();
  const signature = JSON.stringify(read);
  const seen = useRef(signature);
  useEffect(() => {
    if (seen.current === signature) return;
    seen.current = signature;
    queryClient.invalidateQueries({ queryKey: [family] });
  }, [family, signature, queryClient]);
};

/** Asks the searches and the Streamystats rows again when a setting they read changes. */
export const useAskIntegrationsAgain = () => {
  const { settings } = useSettings();
  useAskAgainWhenChanged("search", [
    settings.searchEngine,
    settings.marlinServerUrl,
    settings.streamyStatsServerUrl,
  ]);
  useAskAgainWhenChanged("streamystats", [
    settings.streamyStatsServerUrl,
    settings.streamyStatsMovieRecommendations,
    settings.streamyStatsSeriesRecommendations,
    settings.streamyStatsPromotedWatchlists,
  ]);
};

/**
 * Back to no Streamystats: Jellyfin answers the searches, its home rows and the
 * watchlists tab go back. An address the server gives, locked or not, keeps it
 * on, and the message says so.
 */
export const useDisableStreamystats = () => {
  const { t } = useTranslation();
  const store = useStore();
  const { settings, updateSettings, pluginSettings } = useSettings();
  return {
    locked: pluginSettings?.streamyStatsServerUrl?.locked === true,
    off: !settings.streamyStatsServerUrl,
    disable: () => {
      updateSettings({
        streamyStatsServerUrl: "",
        searchEngine: "Jellyfin",
        streamyStatsMovieRecommendations: false,
        streamyStatsSeriesRecommendations: false,
        streamyStatsPromotedWatchlists: false,
        hideWatchlistsTab: false,
      });
      // Read after the write, which a lock refuses and the server's address fills.
      if (store.get(effectiveSettingsAtom).streamyStatsServerUrl) {
        toast.info(t("home.settings.plugins.streamystats.toasts.still_on"));
      } else {
        toast.success(t("home.settings.plugins.streamystats.toasts.disabled"));
      }
    },
  };
};

/** Pulls what the Streamyfin plugin sets for every integration. */
export const useRefreshPluginSettings = () => {
  const { t } = useTranslation();
  const { refreshStreamyfinPluginSettings } = useSettings();
  return async () => {
    // Undefined when the plugin could not be read; the refresh logs why.
    const refreshed = await refreshStreamyfinPluginSettings();
    if (refreshed) {
      toast.success(t("home.settings.plugins.streamystats.toasts.refreshed"));
    } else {
      toast.error(
        t("home.settings.plugins.streamystats.toasts.refresh_failed"),
      );
    }
  };
};
