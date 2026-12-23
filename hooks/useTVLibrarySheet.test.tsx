// Spec for the TV library sheet's two routes, app/(auth)/tv-library-sheet-modal
// and tv-library-list-modal, on real routes. It lives here rather than next to
// them because Expo Router turns every file under app/ into a route.
import { router, Stack } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
  within,
} from "expo-router/testing-library";
import { Provider, useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { StyleSheet, Text } from "react-native";
import TVLibraryListModal from "@/app/(auth)/tv-library-list-modal";
import TVLibrarySheetModal from "@/app/(auth)/tv-library-sheet-modal";
import { useTVLibrarySheet } from "@/hooks/useTVLibrarySheet";
import { userAtom } from "@/providers/JellyfinProvider";
import { stubReactNative } from "@/test-utils/reactNative";
import { pressTVBack } from "@/test-utils/tvBackPress";
import {
  type TVLibrarySheetGroup,
  tvLibrarySheetAtom,
} from "@/utils/atoms/tvLibrarySheet";
import { store } from "@/utils/store";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);

jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ callout: 18 }),
}));

const SHEET = "(auth)/tv-library-sheet-modal";
const LIST = "(auth)/tv-library-list-modal";

const mockSheetClosed = jest.fn();

/** Stands for the library page: it owns the picks and keeps the sheet current. */
function LibraryPage() {
  const { openSheet } = useTVLibrarySheet();
  const [open, setOpen] = useState<"Filters" | "Letters" | null>(null);
  const [picks, setPicks] = useState<Record<string, string[]>>({
    Order: ["Name"],
    Genres: ["Drama"],
  });
  const group = (
    key: string,
    values: string[],
    multi = false,
  ): TVLibrarySheetGroup => {
    const picked = picks[key] ?? [];
    return {
      key,
      label: key,
      summary: `${key} set to ${picked.join(" and ") || "nothing"}`,
      multi,
      options: values.map((value) => ({
        label: value,
        value,
        selected: picked.includes(value),
      })),
      onSelect: (value) =>
        setPicks({ ...picks, [key]: multi ? [...picked, value] : [value] }),
    };
  };
  const buildSheet = (title: "Filters" | "Letters") => ({
    title,
    groups:
      title === "Letters"
        ? [group("Letter", ["A", "B"])]
        : [
            group("Order", ["Name", "Date"]),
            group("Genres", ["Drama", "Comedy"], true),
          ],
    onReset: title === "Filters" ? () => setPicks({}) : undefined,
    onClose: () => {
      setOpen(null);
      mockSheetClosed();
    },
  });
  useEffect(() => {
    if (open) store.set(tvLibrarySheetAtom, buildSheet(open));
  }, [open, picks]);
  const show = (title: "Filters" | "Letters") => () => {
    setOpen(title);
    openSheet(buildSheet(title));
  };
  return (
    <>
      <Text onPress={show("Filters")}>Open filters</Text>
      <Text onPress={show("Letters")}>Open letters</Text>
    </>
  );
}

/** The app's own redirect, mounted above the screens as JellyfinProvider does. */
function SignInRedirect() {
  const user = useAtomValue(userAtom);
  useEffect(() => {
    if (!user) router.replace("/login");
  }, [user]);
  return null;
}

const renderApp = () =>
  renderRouter({
    _layout: () => (
      <Provider store={store}>
        <SignInRedirect />
        <Stack>
          <Stack.Screen
            name={SHEET}
            options={{ presentation: "transparentModal" }}
          />
          <Stack.Screen
            name={LIST}
            options={{ presentation: "transparentModal" }}
          />
        </Stack>
      </Provider>
    ),
    index: LibraryPage,
    login: () => <Text>Sign in</Text>,
    [SHEET]: TVLibrarySheetModal,
    [LIST]: TVLibraryListModal,
  });

type App = Awaited<ReturnType<typeof renderApp>>;

const openRoutes = (app: App) =>
  (app.getRouterState()?.routes[0]?.state?.routes ?? []).map(
    (route) => route.name,
  );

const press = async (label: string) => {
  await fireEvent.press(screen.getByText(label));
  await act(async () => {});
};

/**
 * Menu on the Apple TV remote. UIKit takes the top screen away by itself and
 * the navigator only hears of it afterwards, so no back handler runs.
 */
const pressMenu = async () => {
  const top = screen.container
    .queryAll((node) => typeof node.props.onDismissed === "function")
    .at(-1);
  await act(async () => {
    top?.props.onDismissed({ nativeEvent: { dismissCount: 1 } });
  });
};

/** The cards that ask for the focus, one per screen that is up, top one last. */
const preferredCards = () =>
  screen.container
    .queryAll((node) => node.props.hasTVPreferredFocus === true)
    .map(
      (card) =>
        within(card).getAllByText(/.+/, { includeHiddenElements: true })[0]
          .props.children,
    );

/** The pressable a label sits in. */
const card = (label: string) => {
  let node = screen.getByText(label).parent;
  while (node && node.props.focusable === undefined) node = node.parent;
  if (!node) throw new Error(`No card around ${label}`);
  return node;
};

/** The options of the Order list that are drawn and can take the focus. */
const canFocus = () =>
  ["Name", "Date"].filter(
    (label) =>
      screen.queryByText(label) && card(label).props.focusable !== false,
  );

const openSheetOn = async (OS: "ios" | "android", button: string) => {
  stubReactNative({ OS, isTV: true });
  store.set(userAtom, { Id: "viewer" });
  const app = await renderApp();
  await press(button);
  expect(openRoutes(app)).toEqual(["index", SHEET]);
  return app;
};

afterEach(() => {
  jest.restoreAllMocks();
  store.set(tvLibrarySheetAtom, null);
});

// tvOS hands Menu to the top screen, never to JavaScript: a list drawn inside
// the sheet's own route closed the whole sheet with it.
describe("the library sheet on Apple TV", () => {
  test("Menu leaves an open list first, back on its group, then the sheet", async () => {
    const app = await openSheetOn("ios", "Open filters");
    await press("Genres");
    expect(screen.getByText("Comedy")).toBeTruthy();

    await pressMenu();
    expect(openRoutes(app)).toEqual(["index", SHEET]);
    expect(screen.queryByText("Comedy")).toBeNull();
    expect(preferredCards()).toEqual(["Genres"]);
    expect(mockSheetClosed).not.toHaveBeenCalled();

    await pressMenu();
    expect(openRoutes(app)).toEqual(["index"]);
    expect(mockSheetClosed).toHaveBeenCalledTimes(1);
  });

  // Two routes, one backdrop: a second one darkened the page again.
  test("an open list does not dim the page twice", async () => {
    await openSheetOn("ios", "Open filters");
    await press("Genres");

    const backdrops = screen.container.queryAll(
      (node) =>
        StyleSheet.flatten(node.props.style)?.backgroundColor ===
        "rgba(0, 0, 0, 0.5)",
    );
    expect(backdrops).toHaveLength(1);
  });

  test("a list opens on its current pick", async () => {
    await openSheetOn("ios", "Open filters");
    await press("Order");

    expect(preferredCards().at(-1)).toBe("Name");
  });

  // tvOS ignores a card asking for the focus in a modal route and takes the
  // first one it can: the list opened on its first option instead.
  test("only the current pick can take the focus until it has it", async () => {
    await openSheetOn("ios", "Open filters");
    await press("Order");

    expect(canFocus()).toEqual(["Name"]);

    await fireEvent(card("Name"), "focus");
    expect(canFocus()).toEqual(["Name", "Date"]);
  });

  test("a list opens on a pick that is not its first option", async () => {
    await openSheetOn("ios", "Open filters");
    await press("Order");
    await press("Date");
    await press("Order");

    expect(preferredCards().at(-1)).toBe("Date");
    expect(canFocus()).toEqual(["Date"]);
  });

  // The options come from the server: a refresh can drop the one the list was
  // about to focus, and no card could take the focus any more.
  test("a list that gets shorter before it has the focus can still take it", async () => {
    await openSheetOn("ios", "Open filters");
    await press("Order");
    await press("Date");
    await press("Order");

    const sheet = store.get(tvLibrarySheetAtom);
    if (!sheet) throw new Error("No sheet open");
    await act(async () =>
      store.set(tvLibrarySheetAtom, {
        ...sheet,
        groups: sheet.groups.map((group) => ({
          ...group,
          options: group.options.slice(0, 1),
        })),
      }),
    );

    expect(screen.queryByText("Date")).toBeNull();
    expect(preferredCards().at(-1)).toBe("Name");
    expect(canFocus()).toEqual(["Name"]);
  });

  test("one pick answers a list and goes back to its group", async () => {
    const app = await openSheetOn("ios", "Open filters");
    await press("Order");
    expect(openRoutes(app)).toEqual(["index", SHEET, LIST]);

    await press("Date");
    expect(openRoutes(app)).toEqual(["index", SHEET]);
    expect(screen.getByText("Order set to Date")).toBeTruthy();
    expect(preferredCards()).toEqual(["Order"]);
  });

  test("a set being built stays open and keeps every pick after Menu", async () => {
    const app = await openSheetOn("ios", "Open filters");
    await press("Genres");

    await press("Comedy");
    expect(openRoutes(app)).toEqual(["index", SHEET, LIST]);

    await pressMenu();
    expect(screen.getByText("Genres set to Drama and Comedy")).toBeTruthy();
  });

  test("a list opens again after it was left", async () => {
    const app = await openSheetOn("ios", "Open filters");
    await press("Genres");
    await pressMenu();
    await press("Order");

    expect(openRoutes(app)).toEqual(["index", SHEET, LIST]);
    expect(screen.getByText("Date")).toBeTruthy();
  });

  test("Reset clears what a list set and leaves the sheet up", async () => {
    const app = await openSheetOn("ios", "Open filters");
    await press("Genres");
    await press("Comedy");
    await pressMenu();

    await press("library.filters.reset");
    expect(screen.getByText("Genres set to nothing")).toBeTruthy();
    expect(openRoutes(app)).toEqual(["index", SHEET]);
  });

  test("the letters are the sheet itself: one Menu closes them", async () => {
    const app = await openSheetOn("ios", "Open letters");
    expect(screen.getByText("B")).toBeTruthy();

    await pressMenu();
    expect(openRoutes(app)).toEqual(["index"]);
  });

  // The redirect replaces the top route only: the sheet stayed in the stack
  // under the sign-in page.
  test("the session ending over an open list takes the sheet away too", async () => {
    const app = await openSheetOn("ios", "Open filters");
    await press("Genres");
    expect(openRoutes(app)).toEqual(["index", SHEET, LIST]);

    await act(async () => store.set(userAtom, null));

    expect(openRoutes(app)).toEqual(["index", "login"]);
    expect(store.get(tvLibrarySheetAtom)).toBeNull();
  });
});

// Back reaches JavaScript there, and a closed modal route leaves nothing
// focused: the lists stay inside the sheet.
test("on Android TV a list opens inside the sheet and Back leaves it", async () => {
  const app = await openSheetOn("android", "Open filters");
  await press("Genres");
  expect(screen.getByText("Comedy")).toBeTruthy();
  expect(openRoutes(app)).toEqual(["index", SHEET]);

  await act(async () => {
    pressTVBack();
  });
  expect(openRoutes(app)).toEqual(["index", SHEET]);
  expect(screen.queryByText("Comedy")).toBeNull();
  expect(preferredCards()).toEqual(["Genres"]);
});
