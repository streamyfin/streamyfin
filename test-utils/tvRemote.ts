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
 * What a remote sends for a press, on Apple TV (RCTTVRemoteHandler.m) and on
 * Android TV (modules/core/ReactAndroidHWInputDeviceHelper.java) alike: one
 * event, with the key up. Several are sent before any render.
 */
export const remote = (...eventTypes: string[]) =>
  send(eventTypes.map((eventType) => ({ eventType, eventKeyAction: 1 })));

/** What Android TV sends for a key held down, "longRight": one down, then the up. */
export const androidHold = (eventType: string) =>
  send([
    { eventType, eventKeyAction: 0 },
    { eventType, eventKeyAction: 1 },
  ]);
