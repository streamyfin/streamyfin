import { act } from "@testing-library/react-native";
import { useEffect } from "react";
import type { TVRemoteKeyEvent } from "@/hooks/useTVEventHandler";

type Listener = (event: TVRemoteKeyEvent) => void;

const listeners = new Set<Listener>();

/** `@/hooks/useTVEventHandler` driven by the spec: `remote("left")` is a press. */
export const tvEventHandlerModule = {
  useTVEventHandler: (listener: Listener) => {
    useEffect(() => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }, [listener]);
  },
};

const send = (events: readonly TVRemoteKeyEvent[]) =>
  act(async () => {
    for (const event of events) {
      for (const listener of [...listeners]) listener(event);
    }
  });

/**
 * What the Apple TV remote sends. One gesture sends one event, with the key up
 * for a press (RCTTVRemoteHandler.m). Several are sent before any render.
 */
export const remote = (...eventTypes: string[]) =>
  send(eventTypes.map((eventType) => ({ eventType, eventKeyAction: 1 })));

/** What Android TV sends for one key: a down per repeat while it is held, then an up. */
export const androidKey = (eventType: string, { downs = 1 } = {}) =>
  send([
    ...Array.from({ length: downs }, () => ({ eventType, eventKeyAction: 0 })),
    { eventType, eventKeyAction: 1 },
  ]);
