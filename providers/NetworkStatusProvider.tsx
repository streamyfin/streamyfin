import NetInfo from "@react-native-community/netinfo";
import { useQueryClient } from "@tanstack/react-query";
import { useAtom } from "jotai";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  customHeadersVersionAtom,
  getJellyfinHeaders,
} from "@/utils/customHeaders";
import { refetchUnanswered } from "@/utils/query/refetchUnanswered";
import { jellyfinProbe } from "@/utils/serverUrl/probes/jellyfin";

interface NetworkStatusContextType {
  isConnected: boolean;
  serverConnected: boolean | null;
  loading: boolean;
  retryCheck: () => Promise<void>;
}

const NetworkStatusContext = createContext<NetworkStatusContextType | null>(
  null,
);

// Probe the canonical unauthenticated endpoint (/System/Info/Public) instead
// of a HEAD on the server root: subpath reverse proxies, auth-gated web roots
// and HEAD-blocking setups made the root check report the server offline
// while the API worked fine, leaving the home screen empty (#1257).
export async function checkApiReachable(basePath?: string): Promise<boolean> {
  if (!basePath) return false;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const outcome = await jellyfinProbe(
      basePath,
      controller.signal,
      getJellyfinHeaders(basePath),
    );
    return outcome.status === "ok";
  } finally {
    clearTimeout(timer);
  }
}

export function NetworkStatusProvider({ children }: { children: ReactNode }) {
  const [isConnected, setIsConnected] = useState(true);
  const [serverConnected, setServerConnected] = useState<boolean | null>(true);
  const [loading, setLoading] = useState(false);
  const [api] = useAtom(apiAtom);
  const [customHeadersVersion] = useAtom(customHeadersVersionAtom);
  const queryClient = useQueryClient();
  const wasServerConnected = useRef<boolean | null>(null);
  // Only the last check counts: one still waiting on an address the app left,
  // or from before the network went, fails or answers late.
  const lastCheck = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies(customHeadersVersion): a new customHeadersVersion tests the server again
  const validateConnection = useCallback(async () => {
    const check = ++lastCheck.current;
    if (!api?.basePath) return false;
    const reachable = await checkApiReachable(api.basePath);
    if (check === lastCheck.current) setServerConnected(reachable);
    return reachable;
    // customHeadersVersion: re-probe with the headers the user just saved.
  }, [api?.basePath, customHeadersVersion]);

  const retryCheck = useCallback(async () => {
    setLoading(true);
    await validateConnection();
    setLoading(false);
  }, [validateConnection]);

  useEffect(() => {
    // NetInfo's first state comes through a promise, which still calls a
    // listener removed since: that one would check the address the app left.
    let removed = false;
    const unsubscribe = NetInfo.addEventListener(async (state) => {
      if (removed) return;
      setIsConnected(!!state.isConnected);
      if (state.isConnected) {
        await validateConnection();
      } else {
        lastCheck.current++;
        setServerConnected(false);
      }
    });

    return () => {
      removed = true;
      unsubscribe();
    };
  }, [validateConnection]);

  // Refetch active queries when server becomes reachable. What was under way
  // starts over first, and the refetch joins it.
  useEffect(() => {
    if (serverConnected && wasServerConnected.current === false) {
      refetchUnanswered(queryClient);
      queryClient.refetchQueries({ type: "active" }, { cancelRefetch: false });
    }
    wasServerConnected.current = serverConnected;
  }, [serverConnected, queryClient]);

  const value = useMemo<NetworkStatusContextType>(
    () => ({ isConnected, serverConnected, loading, retryCheck }),
    [isConnected, serverConnected, loading, retryCheck],
  );

  return (
    <NetworkStatusContext.Provider value={value}>
      {children}
    </NetworkStatusContext.Provider>
  );
}

export function useNetworkStatus(): NetworkStatusContextType {
  const context = useContext(NetworkStatusContext);
  if (!context) {
    throw new Error(
      "useNetworkStatus must be used within NetworkStatusProvider",
    );
  }
  return context;
}
