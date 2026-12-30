import {
  act,
  type renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { useAtomValue } from "jotai";
import { useEffect } from "react";
import { BackHandler, StyleSheet } from "react-native";
import { userAtom } from "../utils/atoms/api";

/** What a spec of TV modal routes, on real routes, reads and presses. */

type App = Awaited<ReturnType<typeof renderRouter>>;

/** The app's own redirect, mounted above the screens as JellyfinProvider does. */
export function SignInRedirect() {
  const user = useAtomValue(userAtom);
  useEffect(() => {
    // Required here: specs swap expo-router's stub for the package itself.
    if (!user) require("expo-router").router.replace("/login");
  }, [user]);
  return null;
}

/** The routes that are up, the top one last. */
export const openRoutes = (app: App) =>
  (app.getRouterState()?.routes[0]?.state?.routes ?? []).map(
    (route) => route.name,
  );

/**
 * Menu on the Apple TV remote. UIKit takes the top screen away by itself and
 * the navigator only hears of it afterwards, so no back handler runs.
 */
export const pressMenu = async () => {
  const top = screen.container
    .queryAll((node) => typeof node.props.onDismissed === "function")
    .at(-1);
  await act(async () => {
    top?.props.onDismissed({ nativeEvent: { dismissCount: 1 } });
  });
};

type BackListener = Parameters<typeof BackHandler.addEventListener>[1];

let backHandlers: BackListener[] = [];

/**
 * Back on the Android TV remote, once `listenForBack` runs: the last handler
 * asked for goes first, and the navigator closes the top route when none takes
 * the press. React Native's own BackHandler does nothing in Jest.
 */
export const listenForBack = () => {
  backHandlers = [];
  jest
    .spyOn(BackHandler, "addEventListener")
    .mockImplementation((_event, handler) => {
      backHandlers.push(handler);
      return {
        remove: () => {
          backHandlers = backHandlers.filter((other) => other !== handler);
        },
      };
    });
};

export const pressBack = async () => {
  await act(async () => {
    const event = {} as Parameters<BackListener>[0];
    if ([...backHandlers].reverse().some((handler) => handler(event))) return;
    require("expo-router").router.back();
  });
};

/** The cards that ask for the focus, one per screen that is up, top one last. */
export const preferredCards = () =>
  screen.container
    .queryAll((node) => node.props.hasTVPreferredFocus === true)
    .map(
      (card) =>
        within(card).getAllByText(/.+/, { includeHiddenElements: true })[0]
          .props.children,
    );

/** The pressable a text sits in: the text itself never carries `disabled`. */
export const cardOf = (text: ReturnType<typeof screen.getByText>) => {
  let node = text.parent;
  while (node && node.props.focusable === undefined) node = node.parent;
  if (!node) throw new Error(`No card around ${text.props.children}`);
  return node;
};

/** The pressable a label sits in. */
export const cardAround = (label: string) => cardOf(screen.getByText(label));

/** How many times the page under the modals is dimmed. */
export const backdropCount = () =>
  screen.container.queryAll(
    (node) =>
      StyleSheet.flatten(node.props.style)?.backgroundColor ===
      "rgba(0, 0, 0, 0.5)",
  ).length;
