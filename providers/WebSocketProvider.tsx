import { getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import { onlineManager } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useAtomValue } from "jotai";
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
import { useTranslation } from "react-i18next";
import { AppState, type AppStateStatus, Platform } from "react-native";
import { PENDING_STOP_TTL_MS } from "@/constants/Playback";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import { apiAtom } from "@/providers/JellyfinProvider";
import { useNetworkStatus } from "@/providers/NetworkStatusProvider";
import { currentPlayChoice } from "@/utils/cast/playTarget";
import { getJellyfinHeaders, hasHeaders } from "@/utils/customHeaders";
import { getOrSetDeviceId } from "@/utils/device";
import { describeHttpResponse } from "@/utils/errors";
import {
  getAcceptLanguage,
  withAcceptLanguage,
} from "@/utils/jellyfin/acceptLanguage";
import { getWebSocketUrl } from "@/utils/jellyfin/getWebSocketUrl";
import { supportedCommands } from "@/utils/jellyfin/playbackModes";
import {
  createSocketFailureRecorder,
  reportSocketFastRetriesExhausted,
} from "@/utils/jellyfin/socketFailure";
import { withoutValuesRefusedBySocket } from "@/utils/jellyfin/socketHeaders";
import {
  registerBackgroundRetainer,
  SocketLifecycle,
} from "@/utils/jellyfin/socketLifecycle";
import { withUserAgent } from "@/utils/jellyfin/userAgent";
import { logAndCaptureError, writeErrorLog } from "@/utils/log";
import { isVideoSessionOpen } from "@/utils/videoSession";

// Query keys that depend on the set of library items and should be refreshed
// when the server reports that the library changed (items added/removed/updated).
const LIBRARY_CHANGE_QUERY_KEYS = [
  ["home"],
  ["library-items"],
  ["filters"],
  ["nextUp-all"],
  ["nextUp"],
  ["resumeItems"],
  ["seasons"],
  ["episodes"],
] as const;

// Query keys that depend on per-user playback state (resume position, played
// status, favorites) and should be refreshed when the server reports a
// `UserDataChanged`. Scoped to the progression-based sections so finishing an
// episode does not pointlessly refetch "recently added" or suggestions.
const USER_DATA_CHANGE_QUERY_KEYS = [
  ["home", "continueAndNextUp"],
  ["home", "resumeItems"],
  ["home", "nextUp-all"],
  ["home", "heroItems"],
  ["resumeItems"],
  ["nextUp-all"],
  ["nextUp"],
] as const;

// The start tab of a music library: its shortcuts follow what was played.
const MUSIC_PLAYED_QUERY_KEYS = [
  ["music-recently-played"],
  ["music-frequently-played"],
] as const;

interface WebSocketMessage {
  MessageType: string;
  Data: any;
  receivedInBackground: boolean;
  // Add other fields as needed
}

interface WebSocketProviderProps {
  children: ReactNode;
}

/**
 * Handler invoked for every message of a given `MessageType`. Receives the
 * message `Data` payload and the full message.
 */
type WebSocketMessageHandler = (data: any, message: WebSocketMessage) => void;

interface WebSocketContextType {
  isConnected: boolean;
  /**
   * Dispatch is live. Only a pending Stop survives for a later player.
   * Frames can arrive between renders, so read refs or getters in handlers.
   */
  subscribe: (
    messageType: string,
    handler: WebSocketMessageHandler,
  ) => () => void;
  /** Sends a message to the server; false while the socket is not open, as `isConnected` says. */
  send: (messageType: string, data: string) => boolean;
  /** Keeps a Stop for the player that opens next. */
  holdStop: (stop: WebSocketMessage) => void;
  consumePendingStop: () => WebSocketMessage | null;
  /** Native playback owns whether backgrounding leaves its SyncPlay group. */
  retainInBackground: () => () => void;
}

const WebSocketContext = createContext<WebSocketContextType | null>(null);

/** React Native's WebSocket constructor, which also takes request headers. */
type RNWebSocketConstructor = new (
  url: string,
  protocols: string[] | string | undefined,
  options: { headers: Record<string, string> },
) => WebSocket;

export const WebSocketProvider = ({ children }: WebSocketProviderProps) => {
  const api = useAtomValue(apiAtom);
  const { isConnected: isNetworkConnected, serverConnected } =
    useNetworkStatus();
  // Report a failed fast retry window once; recovery keeps retrying slowly.
  const reportedSocketRetryExhaustionRef = useRef(false);
  // The server localizes what it sends over the socket from the language of
  // the handshake, so a new language needs a new socket. useTranslation is
  // what re-renders this provider when the language changes.
  useTranslation();
  const acceptLanguage = getAcceptLanguage();
  const serverConnectedRef = useRef(serverConnected);
  serverConnectedRef.current = serverConnected;
  const previousServerConnectedRef = useRef(serverConnected);
  const [isConnected, setIsConnected] = useState(false);
  const [socketLifecycle] = useState(
    () =>
      new SocketLifecycle(
        () => AppState.currentState,
        () => setIsConnected(false),
      ),
  );
  const queryClient = useNetworkAwareQueryClient();
  const deviceId = useMemo(() => {
    return getOrSetDeviceId();
  }, []);
  const reconnectAttemptsRef = useRef(0);
  const libraryChangeDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(
    null,
  );
  const userDataChangeDebounceRef = useRef<ReturnType<
    typeof setTimeout
  > | null>(null);

  // Pub/sub registry: messageType -> set of handlers. Stored in a ref so
  // subscribing/dispatching never triggers a re-render.
  const listenersRef = useRef<Map<string, Set<WebSocketMessageHandler>>>(
    new Map(),
  );
  const pendingLaunch = useRef<{
    stop: WebSocketMessage;
    choice: number;
    expiresAt: number;
  } | null>(null);

  const holdStop = useCallback((stop: WebSocketMessage) => {
    pendingLaunch.current = {
      stop,
      choice: currentPlayChoice(),
      expiresAt: Date.now() + PENDING_STOP_TTL_MS,
    };
  }, []);

  const consumePendingStop = useCallback(() => {
    const launch = pendingLaunch.current;
    pendingLaunch.current = null;
    if (!launch || Date.now() >= launch.expiresAt) return null;
    // A newer play since the Stop arrived starts a different launch: only the
    // launch the Stop followed may still consume it.
    return launch.choice === currentPlayChoice() ? launch.stop : null;
  }, []);

  const subscribe = useCallback(
    (messageType: string, handler: WebSocketMessageHandler) => {
      const listeners = listenersRef.current;
      let handlers = listeners.get(messageType);
      if (!handlers) {
        handlers = new Set();
        listeners.set(messageType, handlers);
      }
      handlers.add(handler);
      return () => {
        handlers?.delete(handler);
        // Only drop the map entry if it still points at THIS set. After an
        // unsubscribe + re-subscribe for the same type, a stale second call to
        // this cleanup would otherwise delete the new subscribers' set and
        // silently stop delivering their messages.
        if (
          handlers &&
          handlers.size === 0 &&
          listeners.get(messageType) === handlers
        ) {
          listeners.delete(messageType);
        }
      };
    },
    [],
  );

  const send = useCallback(
    (messageType: string, data: string) =>
      socketLifecycle.send({ MessageType: messageType, Data: data }),
    [socketLifecycle],
  );

  const dispatchMessage = useCallback(
    (message: WebSocketMessage) => {
      const handlers = listenersRef.current.get(message.MessageType);
      // Native and music listeners stay subscribed even while no video player
      // can handle a Stop between the route push and the JS player's mount.
      if (message.MessageType === "Play") {
        pendingLaunch.current = null;
      } else if (
        (message.MessageType === "Playstate" ||
          message.MessageType === "GeneralCommand") &&
        (message.Data?.Command || message.Data?.Name) === "Stop" &&
        !isVideoSessionOpen()
      ) {
        holdStop(message);
      }
      if (!handlers || handlers.size === 0) return;
      // Copy to tolerate handlers that unsubscribe during dispatch.
      for (const handler of [...handlers]) {
        // Isolate each handler so one throwing subscriber can't abort the rest
        // (and isn't misreported as a parse failure by the outer onmessage catch).
        try {
          handler(message.Data, message);
        } catch (error) {
          logAndCaptureError("WebSocket message handler threw", error, {
            messageType: message.MessageType,
          });
        }
      }
    },
    [holdStop],
  );

  const connectWebSocket = useCallback(() => {
    // Cancel any reconnect queued by a previous onerror before opening a new
    // socket, so we never end up with two live sockets — each would double the
    // message fan-out and double-invalidate queries.
    socketLifecycle.cancelReconnect();

    if (
      !deviceId ||
      !api?.accessToken ||
      !isNetworkConnected ||
      !socketLifecycle.canConnect()
    ) {
      return;
    }

    const url = getWebSocketUrl(api.basePath, api.accessToken, deviceId);
    // Not an http(s) base path: go without live updates rather than throw out
    // of this effect, which would unmount every provider below the root. The
    // address stays out of the message, which becomes a Sentry breadcrumb.
    if (!url) {
      writeErrorLog("WebSocket: server address is not an http(s) URL");
      return;
    }

    // React Native's WebSocket takes request headers as a third argument (the
    // DOM typings don't know about it), so a server behind an access gateway
    // can complete the upgrade handshake.
    const headers = withUserAgent(
      withAcceptLanguage(
        withoutValuesRefusedBySocket(getJellyfinHeaders(api.basePath)),
        acceptLanguage,
      ),
    );
    const newWebSocket = hasHeaders(headers)
      ? new (WebSocket as unknown as RNWebSocketConstructor)(url, undefined, {
          headers,
        })
      : new WebSocket(url);
    socketLifecycle.setSocket(newWebSocket);
    let keepAliveInterval: ReturnType<typeof setInterval> | null = null;

    const fastReconnectAttempts = 5;
    const fastReconnectDelay = 10000;
    const slowReconnectDelay = 60000;

    newWebSocket.onopen = () => {
      if (!socketLifecycle.isCurrent(newWebSocket)) return;
      setIsConnected(true);
      reconnectAttemptsRef.current = 0;
      socketLifecycle.cancelReconnect();
      keepAliveInterval = setInterval(() => {
        socketLifecycle.sendKeepAlive(newWebSocket);
      }, 30000);
    };

    const failure = createSocketFailureRecorder();

    const scheduleReconnect = () => {
      if (
        !socketLifecycle.isCurrent(newWebSocket) ||
        socketLifecycle.hasPendingReconnect()
      )
        return;
      const fastRetriesExhausted =
        reconnectAttemptsRef.current >= fastReconnectAttempts;
      if (
        fastRetriesExhausted &&
        serverConnectedRef.current === true &&
        !reportedSocketRetryExhaustionRef.current
      ) {
        // The close event following an error supplies the failure reason.
        // Keep proxy refusals out of reports, and continue capped slow retries.
        reportedSocketRetryExhaustionRef.current = true;
        setTimeout(() => {
          if (socketLifecycle.isCurrent(newWebSocket))
            reportSocketFastRetriesExhausted(failure.describe());
        }, 0);
      }
      if (
        socketLifecycle.scheduleReconnect(
          newWebSocket,
          fastRetriesExhausted ? slowReconnectDelay : fastReconnectDelay,
          connectWebSocket,
        )
      )
        reconnectAttemptsRef.current = Math.min(
          fastReconnectAttempts,
          reconnectAttemptsRef.current + 1,
        );
    };

    newWebSocket.onerror = (event) => {
      if (!socketLifecycle.isCurrent(newWebSocket)) return;
      // Don't log errors - this is expected when offline or server unreachable
      setIsConnected(false);
      failure.error(event);
      scheduleReconnect();
    };

    newWebSocket.onclose = (event) => {
      if (keepAliveInterval) {
        clearInterval(keepAliveInterval);
      }
      if (!socketLifecycle.isCurrent(newWebSocket)) return;
      setIsConnected(false);
      failure.close(event);
      scheduleReconnect();
    };
    newWebSocket.onmessage = (e) => {
      if (!socketLifecycle.isCurrent(newWebSocket)) return;
      try {
        const message: WebSocketMessage = {
          ...JSON.parse(e.data),
          receivedInBackground: AppState.currentState !== "active",
        };
        // Native PiP/backgrounding can suspend JS interval timers. Respond
        // in the message handler rather than wait for the next heartbeat.
        socketLifecycle.respondToKeepAlive(newWebSocket, message.MessageType);
        // Pub/sub: deliver to every subscriber without coalescing and without
        // touching state — a frame must not knock the context into a re-render.
        dispatchMessage(message);
      } catch (error) {
        logAndCaptureError("Error parsing WebSocket message", error);
      }
    };

    return () => {
      if (keepAliveInterval) {
        clearInterval(keepAliveInterval);
      }
      socketLifecycle.closeSocket(newWebSocket);
    };
  }, [
    api,
    deviceId,
    isNetworkConnected,
    dispatchMessage,
    socketLifecycle,
    acceptLanguage,
  ]);

  // Through a ref, so that the players' leases outlive a new connection.
  // Set during render: a child's effect can take a lease before ours run, and
  // would connect with the previous account.
  const connectWebSocketRef = useRef(connectWebSocket);
  connectWebSocketRef.current = connectWebSocket;

  const retainInBackground = useCallback(() => {
    const release = socketLifecycle.retainInBackground();
    // Taken once the app is away, a lease finds the socket already closed,
    // and nothing else opens one before the app returns.
    if (
      AppState.currentState === "background" &&
      !socketLifecycle.hasPendingReconnect()
    )
      connectWebSocketRef.current();
    return release;
  }, [socketLifecycle]);

  const handleLibraryChanged = useCallback(
    (data: any) => {
      // Jellyfin sends LibraryChanged when a scan adds/updates/removes items.
      // Only refresh when something actually changed in the item set.
      const hasChanges =
        (data?.ItemsAdded?.length ?? 0) > 0 ||
        (data?.ItemsRemoved?.length ?? 0) > 0 ||
        (data?.ItemsUpdated?.length ?? 0) > 0 ||
        (data?.FoldersAddedTo?.length ?? 0) > 0 ||
        (data?.FoldersRemovedFrom?.length ?? 0) > 0;

      if (!hasChanges) {
        return;
      }

      // A single scan can emit several LibraryChanged messages in quick
      // succession, so debounce the invalidation to refetch only once.
      if (libraryChangeDebounceRef.current) {
        clearTimeout(libraryChangeDebounceRef.current);
      }
      libraryChangeDebounceRef.current = setTimeout(() => {
        for (const queryKey of LIBRARY_CHANGE_QUERY_KEYS) {
          queryClient.invalidateQueries({ queryKey: [...queryKey] });
        }
      }, 1000);
    },
    [queryClient],
  );

  const refetchPlayedMusic = useCallback(
    async (queryKey: string[]) => {
      // Offline nothing would start again what is cancelled here.
      if (!onlineManager.isOnline()) return;
      // A first load still running would be reused, and it may have left
      // before the song was played.
      await queryClient.cancelQueries({ queryKey });
      await queryClient.invalidateQueries({ queryKey });
    },
    [queryClient],
  );

  const handleUserDataChanged = useCallback(
    (data: any) => {
      // Jellyfin sends UserDataChanged when playback position, played status
      // or favorites change (e.g. finishing an episode, starting a song). Only
      // the lists that go by what was played care about it.
      if (!((data?.UserDataList?.length ?? 0) > 0)) {
        return;
      }

      // Finishing an item can emit several UserDataChanged messages, so
      // debounce to invalidate the affected sections only once.
      if (userDataChangeDebounceRef.current) {
        clearTimeout(userDataChangeDebounceRef.current);
      }
      userDataChangeDebounceRef.current = setTimeout(() => {
        for (const queryKey of USER_DATA_CHANGE_QUERY_KEYS) {
          queryClient.invalidateQueries({ queryKey: [...queryKey] });
        }
        for (const queryKey of MUSIC_PLAYED_QUERY_KEYS) {
          void refetchPlayedMusic([...queryKey]);
        }
      }, 800);
    },
    [queryClient, refetchPlayedMusic],
  );

  // Refresh library-dependent queries when the server reports a change.
  useEffect(
    () => subscribe("LibraryChanged", handleLibraryChanged),
    [subscribe, handleLibraryChanged],
  );

  // Refresh "Continue Watching" / "Next Up" when playback state changes.
  useEffect(
    () => subscribe("UserDataChanged", handleUserDataChanged),
    [subscribe, handleUserDataChanged],
  );

  useEffect(() => {
    return () => {
      if (libraryChangeDebounceRef.current) {
        clearTimeout(libraryChangeDebounceRef.current);
      }
      if (userDataChangeDebounceRef.current) {
        clearTimeout(userDataChangeDebounceRef.current);
      }
      socketLifecycle.cancelReconnect();
    };
  }, [socketLifecycle]);

  // Playback outside React (the audio session) holds this socket in the
  // background through the module's lease, as native playback does through
  // the context.
  useEffect(
    () => registerBackgroundRetainer(retainInBackground),
    [retainInBackground],
  );

  // The server-initiated "Play me this item" command is handled by
  // NativePlayerProvider (mounted below this provider): it presents the
  // native player when active, and falls back to the JS player route.

  useEffect(() => {
    const cleanup = connectWebSocket();
    return () => {
      cleanup?.();
      // A foreground/error reconnect may have replaced the initial socket.
      // Session/network teardown must close the current one even with a lease.
      socketLifecycle.close();
      setIsConnected(false);
    };
  }, [connectWebSocket, socketLifecycle]);

  // Home's Retry proves that an unreachable server has recovered. Restart
  // the fast retry window immediately, without replacing a healthy socket.
  useEffect(() => {
    const previous = previousServerConnectedRef.current;
    previousServerConnectedRef.current = serverConnected;
    if (
      previous === false &&
      serverConnected === true &&
      socketLifecycle.canConnect()
    ) {
      reconnectAttemptsRef.current = 0;
      connectWebSocket();
    }
  }, [serverConnected, connectWebSocket, socketLifecycle]);

  useEffect(() => {
    if (!deviceId || !api?.accessToken || !isNetworkConnected) {
      return;
    }

    const init = async () => {
      try {
        await getSessionApi(api).postFullCapabilities({
          clientCapabilitiesDto: {
            AppStoreUrl:
              "https://apps.apple.com/us/app/streamyfin/id6593660679",
            IconUrl:
              "https://raw.githubusercontent.com/streamyfin/streamyfin/refs/heads/develop/assets/images/streamyfin-client-badge.png",
            PlayableMediaTypes: ["Audio", "Video"],
            SupportedCommands: supportedCommands(Platform.isTV),
            SupportsMediaControl: true,
            SupportsPersistentIdentifier: true,
          },
        });
      } catch (error) {
        // Connectivity failures are filtered centrally; 401 is routine
        // session expiry (the auth interceptor handles it). What remains is
        // a server rejection that silently breaks remote control — and the
        // response's content type, Server header and the kind of body it
        // came with are what tell Jellyfin's own refusal apart from a proxy
        // that blocks the POST, or turns it into a GET via an http→https
        // redirect (405). The body itself is not sent: describeHttpResponse
        // only quotes a reason it knows to be fixed words, and cuts the two
        // headers down to the product and the media type they name.
        if (isAxiosError(error) && error.response?.status === 401) return;
        if (isAxiosError(error) && error.response?.status === 404) {
          // Jellyfin's own ExceptionMiddleware answers 404 ("Error processing
          // request.", text/plain) when this POST races session registration
          // at start/resume; the session appears moments later and the effect
          // re-posts on the next api/network change. Timing, not an app bug —
          // local log only.
          writeErrorLog(
            "Posting session capabilities failed",
            describeHttpResponse(error),
          );
          return;
        }
        // logAndCaptureError describes the response on the event itself.
        logAndCaptureError("Posting session capabilities failed", error);
      }
    };

    init();
  }, [api, deviceId, isNetworkConnected]);

  useEffect(() => {
    const handleAppStateChange = (state: AppStateStatus) => {
      if (socketLifecycle.onAppState(state)) connectWebSocket();
    };

    const subscription = AppState.addEventListener(
      "change",
      handleAppStateChange,
    );

    return () => {
      subscription.remove();
    };
  }, [socketLifecycle, connectWebSocket]);
  // Memoized: only isConnected changes the value. Frames go through
  // listenersRef and never pass through here — not even the 30s keep-alive
  // re-renders consumers.
  const value = useMemo<WebSocketContextType>(
    () => ({
      isConnected,
      subscribe,
      send,
      holdStop,
      consumePendingStop,
      retainInBackground,
    }),
    [
      isConnected,
      subscribe,
      send,
      holdStop,
      consumePendingStop,
      retainInBackground,
    ],
  );
  return (
    <WebSocketContext.Provider value={value}>
      {children}
    </WebSocketContext.Provider>
  );
};

export const useWebSocketContext = (): WebSocketContextType => {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error(
      "useWebSocketContext must be used within a WebSocketProvider",
    );
  }
  return context;
};
