// Spec for the PIN and password steps of the TV user switch sheet on real
// routes, app/(auth)/tv-user-switch-modal and tv-user-switch-entry-modal. It
// lives here rather than next to them because Expo Router turns every file
// under app/ into a route. The sheet itself: hooks/useTVUserSwitchModal.test.tsx.
import { Stack } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { Provider } from "jotai";
import { Alert, StyleSheet, Text } from "react-native";
import TVUserSwitchEntryModal from "@/app/(auth)/tv-user-switch-entry-modal";
import TVUserSwitchModalPage from "@/app/(auth)/tv-user-switch-modal";
import { TV_PANEL_BACKING } from "@/constants/Colors";
import { useTVUserSwitchModal } from "@/hooks/useTVUserSwitchModal";
import { userAtom } from "@/providers/JellyfinProvider";
import { stubReactNative } from "@/test-utils/reactNative";
import { pressTVBack } from "@/test-utils/tvBackPress";
import {
  backdropCount,
  cardAround,
  openRoutes,
  preferredCards,
  pressMenu,
  SignInRedirect,
} from "@/test-utils/tvModalRoutes";
import {
  tvUserSwitchEntryAtom,
  tvUserSwitchModalAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import {
  type AccountSecurityType,
  verifyAccountPIN,
} from "@/utils/secureCredentials";
import { store } from "@/utils/store";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => jest.requireActual("expo-router/build/index"));

jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/utils/secureCredentials", () => ({ verifyAccountPIN: jest.fn() }));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
}));
jest.mock("@/components/tv", () => ({
  useTVFocusAnimation: () => ({ focused: false, animatedStyle: {} }),
}));

const SHEET = "(auth)/tv-user-switch-modal";
const ENTRY = "(auth)/tv-user-switch-entry-modal";

const PIN_TITLE = "pin.enter_pin";
const PASSWORD_TITLE = "password.enter_password";
const PASSWORD_FIELD = "login.password_placeholder";

const onAccountSelect = jest.fn();
const onPasswordSubmit = jest.fn<Promise<void>, [string, string]>();
const onAccountRemove = jest.fn<Promise<void>, [{ username: string }]>();

type Saved = [userId: string, username: string, AccountSecurityType];
const EVERY_KIND: Saved[] = [
  ["user-1", "Ada", "none"],
  ["user-2", "Bea", "pin"],
  ["user-3", "Cyd", "password"],
];
let saved = EVERY_KIND;

function SettingsPage() {
  const { showUserSwitchModal } = useTVUserSwitchModal();
  return (
    <Text
      onPress={() =>
        showUserSwitchModal(
          {
            address: "http://jellyfin.test",
            name: "Home",
            accounts: saved.map(([userId, username, securityType]) => ({
              userId,
              username,
              securityType,
              savedAt: 0,
            })),
          },
          "user-1",
          { onAccountSelect, onPasswordSubmit, onAccountRemove },
        )
      }
    >
      Switch user
    </Text>
  );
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
            name={ENTRY}
            options={{ presentation: "transparentModal" }}
          />
        </Stack>
      </Provider>
    ),
    index: SettingsPage,
    login: () => <Text>Sign in</Text>,
    [SHEET]: TVUserSwitchModalPage,
    [ENTRY]: TVUserSwitchEntryModal,
  });

/** Presses a label, then waits for what it brings up. */
const press = async (label: string, brings?: string) => {
  await fireEvent.press(screen.getByText(label));
  if (brings) await screen.findByText(brings);
};

const openSheetOn = async (OS: "ios" | "android") => {
  stubReactNative({ OS, isTV: true });
  store.set(userAtom, { Id: "user-1" });
  const app = await renderApp();
  await press("Switch user", "Bea");
  expect(openRoutes(app)).toEqual(["index", SHEET]);
  return app;
};

/** Not a password anyone has, only something to look for afterwards. */
const TYPED = "typed-text";

/** Sends the password step of Cyd; what it returns settles the sign-in. */
const submitPassword = async () => {
  const login = Promise.withResolvers<void>();
  onPasswordSubmit.mockReturnValueOnce(login.promise);
  await press("Cyd", PASSWORD_TITLE);
  const input = screen.getByPlaceholderText(PASSWORD_FIELD);
  await fireEvent.changeText(input, TYPED);
  await act(async () => {
    void input.props.onSubmitEditing();
  });
  expect(onPasswordSubmit).toHaveBeenCalledWith("Cyd", TYPED);
  return login;
};

/** Four digits, which is when the pad checks them. */
const enterPIN = async () => {
  for (let digit = 0; digit < 4; digit++) await press("1");
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  store.set(tvUserSwitchModalAtom, null);
  saved = EVERY_KIND;
});

/** Opens an account's PIN step, asks for "Forgot PIN?" and answers the alert. */
const forgetPIN = async (
  name: string,
  answer: "common.cancel" | "common.continue",
) => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await press(name, PIN_TITLE);
  await press("pin.forgot_pin");
  const buttons = alert.mock.lastCall?.[2];
  await act(async () => {
    buttons?.find(({ text }) => text === answer)?.onPress?.();
  });
};

const cards = () =>
  ["Ada", "Bea", "Cyd"].filter((name) => screen.queryByText(name));

// tvOS hands Menu to the top screen, never to JavaScript: a step drawn inside
// the sheet's own route closed the whole sheet with it.
describe("the user switch sheet on Apple TV", () => {
  test.each([
    ["Bea", PIN_TITLE],
    ["Cyd", PASSWORD_TITLE],
  ])(
    "Menu leaves %s's step first, back on the card, then the sheet",
    async (name, title) => {
      const app = await openSheetOn("ios");
      await press(name, title);
      expect(openRoutes(app)).toEqual(["index", SHEET, ENTRY]);

      await pressMenu();
      expect(openRoutes(app)).toEqual(["index", SHEET]);
      expect(screen.queryByText(title)).toBeNull();
      expect(preferredCards()).toEqual([name]);
      expect(store.get(tvUserSwitchModalAtom)).not.toBeNull();

      await pressMenu();
      expect(openRoutes(app)).toEqual(["index"]);
      expect(store.get(tvUserSwitchModalAtom)).toBeNull();
    },
  );

  // Two routes, one backdrop: a second one darkened the page again. The cards
  // stay drawn under the password, at the same edge, so its panel hides them.
  // The PIN pad sits in the middle and keeps its own darker backdrop for that.
  test("the password step dims nothing more and hides the cards behind its panel", async () => {
    await openSheetOn("ios");
    expect(backdropCount()).toBe(1);

    await press("Cyd", PASSWORD_TITLE);
    expect(backdropCount()).toBe(1);
    expect(
      StyleSheet.flatten(screen.getByTestId("tv-password-panel").props.style)
        .backgroundColor,
    ).toBe(TV_PANEL_BACKING);
  });

  test("the right PIN switches to the account and closes both routes", async () => {
    jest.mocked(verifyAccountPIN).mockResolvedValueOnce(true);
    const app = await openSheetOn("ios");
    await press("Bea", PIN_TITLE);
    await enterPIN();

    expect(
      onAccountSelect.mock.calls.map(([{ username }]) => username),
    ).toEqual(["Bea"]);
    expect(openRoutes(app)).toEqual(["index"]);
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  test("a PIN still being checked is dropped once Menu leaves its step", async () => {
    const check = Promise.withResolvers<boolean>();
    jest.mocked(verifyAccountPIN).mockReturnValueOnce(check.promise);
    const app = await openSheetOn("ios");
    await press("Bea", PIN_TITLE);
    await enterPIN();
    await pressMenu();

    await act(async () => check.resolve(true));
    expect(onAccountSelect).not.toHaveBeenCalled();
    expect(openRoutes(app)).toEqual(["index", SHEET]);
  });

  test("the right password closes both routes once", async () => {
    const app = await openSheetOn("ios");
    const login = await submitPassword();
    // The account goes live before the sign-in has finished its last steps.
    await act(async () => store.set(userAtom, { Id: "user-3" }));
    expect(openRoutes(app)).toEqual(["index"]);

    await act(async () => login.resolve());
    expect(openRoutes(app)).toEqual(["index"]);
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  // Signing in again to the account already in use changes no user id.
  test("a password that leaves the user as is closes both routes too", async () => {
    const app = await openSheetOn("ios");
    const login = await submitPassword();
    await act(async () => login.resolve());
    expect(openRoutes(app)).toEqual(["index"]);
  });

  test("a wrong password stays on its step", async () => {
    const app = await openSheetOn("ios");
    const login = await submitPassword();
    await act(async () => login.reject(new Error("refused")));
    expect(screen.getByText("password.invalid_password")).toBeTruthy();
    expect(openRoutes(app)).toEqual(["index", SHEET, ENTRY]);
  });

  // A password that was sent goes through even once its step is left.
  test.each([
    ["on the cards", undefined],
    ["on another account's step", "Bea"],
  ])(
    "a sign-in that lands after Menu, %s, closes everything",
    async (_where, reopened) => {
      const app = await openSheetOn("ios");
      const login = await submitPassword();
      await pressMenu();
      expect(openRoutes(app)).toEqual(["index", SHEET]);
      if (reopened) await press(reopened, PIN_TITLE);

      await act(async () => store.set(userAtom, { Id: "user-3" }));
      expect(openRoutes(app)).toEqual(["index"]);
      await act(async () => login.resolve());
      expect(openRoutes(app)).toEqual(["index"]);
    },
  );

  // The redirect replaces the top route only: the sheet stayed in the stack
  // under the sign-in page.
  test("the session ending over a step takes the sheet away too", async () => {
    const app = await openSheetOn("ios");
    await press("Bea", PIN_TITLE);
    await act(async () => store.set(userAtom, null));

    expect(openRoutes(app)).toEqual(["index", "login"]);
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  test("what is typed stays out of the routes and the atoms", async () => {
    const app = await openSheetOn("ios");
    await submitPassword();
    expect(openRoutes(app)).toEqual(["index", SHEET, ENTRY]);

    for (const kept of [
      app.getRouterState(),
      store.get(tvUserSwitchEntryAtom),
      store.get(tvUserSwitchModalAtom),
    ]) {
      expect(JSON.stringify(kept)).not.toContain(TYPED);
    }
  });
});

// Apple TV drops a focus request made inside a modal route. It gave the focus
// to the first card left, the account in use, which cannot be picked.
test("on Apple TV only the card after a forgotten one takes the focus back", async () => {
  onAccountRemove.mockResolvedValueOnce();
  await openSheetOn("ios");
  await fireEvent(cardAround("Bea"), "focus");
  await forgetPIN("Bea", "common.continue");
  const selectable = () =>
    cards().filter((name) => cardAround(name).props.focusable !== false);
  expect(selectable()).toEqual(["Cyd"]);

  await fireEvent(cardAround("Cyd"), "focus");
  expect(selectable()).toEqual(["Ada", "Cyd"]);
});

// Two removals on a slow keychain: the first one to end moves the cards up
// under the second.
test("on Apple TV the focus goes to the card after a forgotten one, an earlier one gone too", async () => {
  saved = [
    ["user-1", "Ada", "none"],
    ["user-2", "Bea", "pin"],
    ["user-3", "Cyd", "pin"],
    ["user-4", "Dan", "none"],
    ["user-5", "Eve", "none"],
  ];
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  onAccountRemove
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  await openSheetOn("ios");
  await forgetPIN("Bea", "common.continue");
  await forgetPIN("Cyd", "common.continue");

  await act(async () => first.resolve());
  expect(preferredCards()).toEqual(["Cyd"]);
  await act(async () => second.resolve());
  expect(preferredCards()).toEqual(["Dan"]);
});

// The account in use is not always saved: one saved account is enough then, as
// it is for the row that opens the sheet.
describe.each(["ios", "android"] as const)("opening the sheet on %s", (OS) => {
  test("one saved account that is not in use gets its card and the focus", async () => {
    saved = [["user-2", "Bea", "pin"]];
    await openSheetOn(OS);
    expect(cards()).toEqual(["Bea"]);
    expect(preferredCards()).toEqual(["Bea"]);
  });

  test("the account in use alone opens nothing", async () => {
    saved = [["user-1", "Ada", "none"]];
    stubReactNative({ OS, isTV: true });
    store.set(userAtom, { Id: "user-1" });
    const app = await renderApp();
    await press("Switch user");
    expect(openRoutes(app)).toEqual(["index"]);
  });
});

// Back reaches JavaScript there, and a closed modal route leaves nothing
// focused: the steps stay inside the sheet.
test("on Android TV a step opens inside the sheet and Back returns to the first card", async () => {
  const app = await openSheetOn("android");
  await press("Cyd", PASSWORD_TITLE);
  expect(openRoutes(app)).toEqual(["index", SHEET]);

  await act(async () => {
    pressTVBack();
  });
  expect(openRoutes(app)).toEqual(["index", SHEET]);
  await screen.findByText("Cyd");
  expect(preferredCards()).toEqual(["Ada"]);
});

// The alert says the saved account goes away. It only closed the step.
describe.each(["ios", "android"] as const)("Forgot PIN? on %s", (OS) => {
  test("removes the account and returns to the cards that are left", async () => {
    onAccountRemove.mockResolvedValueOnce();
    const app = await openSheetOn(OS);
    await forgetPIN("Bea", "common.continue");

    expect(
      onAccountRemove.mock.calls.map(([{ username }]) => username),
    ).toEqual(["Bea"]);
    expect(openRoutes(app)).toEqual(["index", SHEET]);
    await screen.findByText("Cyd");
    expect(cards()).toEqual(["Ada", "Cyd"]);
    expect(preferredCards()).toEqual([OS === "ios" ? "Cyd" : "Ada"]);
    expect(onAccountSelect).not.toHaveBeenCalled();
  });

  test("the last card going away leaves the focus on the one before", async () => {
    saved = [
      ["user-1", "Ada", "none"],
      ["user-2", "Bea", "pin"],
      ["user-3", "Cyd", "pin"],
    ];
    onAccountRemove.mockResolvedValueOnce();
    const app = await openSheetOn(OS);
    await forgetPIN("Cyd", "common.continue");

    expect(openRoutes(app)).toEqual(["index", SHEET]);
    expect(cards()).toEqual(["Ada", "Bea"]);
    expect(preferredCards()).toEqual([OS === "ios" ? "Bea" : "Ada"]);
  });

  // Its card cannot be picked: the sheet stayed open on it alone.
  test("closes the sheet once only the account in use is left", async () => {
    saved = [
      ["user-1", "Ada", "none"],
      ["user-2", "Bea", "pin"],
    ];
    onAccountRemove.mockResolvedValueOnce();
    const app = await openSheetOn(OS);
    await forgetPIN("Bea", "common.continue");

    expect(openRoutes(app)).toEqual(["index"]);
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  // The account in use has no card when it was never saved.
  test("closes the sheet once no card is left", async () => {
    saved = [
      ["user-2", "Bea", "pin"],
      ["user-3", "Cyd", "pin"],
    ];
    onAccountRemove.mockResolvedValue();
    const app = await openSheetOn(OS);
    await forgetPIN("Bea", "common.continue");
    expect(openRoutes(app)).toEqual(["index", SHEET]);
    expect(cards()).toEqual(["Cyd"]);

    await forgetPIN("Cyd", "common.continue");
    expect(openRoutes(app)).toEqual(["index"]);
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
  });

  test("Cancel removes nothing and stays on the PIN", async () => {
    await openSheetOn(OS);
    await forgetPIN("Bea", "common.cancel");

    expect(onAccountRemove).not.toHaveBeenCalled();
    expect(screen.getByText(PIN_TITLE)).toBeTruthy();
  });

  test("keeps the card of an account that could not be removed", async () => {
    onAccountRemove.mockRejectedValueOnce(new Error("keychain"));
    await openSheetOn(OS);
    await forgetPIN("Bea", "common.continue");

    expect(onAccountRemove).toHaveBeenCalledTimes(1);
    await screen.findByText("Bea");
    expect(cards()).toEqual(["Ada", "Bea", "Cyd"]);
  });

  describe("while the keychain has not answered", () => {
    let removal: PromiseWithResolvers<void>;
    // The wait outlives the sheet: left open, it would reach the next test.
    afterEach(async () => {
      await act(async () => removal.resolve());
      jest.mocked(verifyAccountPIN).mockReset();
    });

    /** Bea's removal, confirmed and still waiting, back on the cards. */
    const waitingRemoval = async () => {
      removal = Promise.withResolvers<void>();
      onAccountRemove.mockReturnValueOnce(removal.promise);
      const app = await openSheetOn(OS);
      await forgetPIN("Bea", "common.continue");
      await screen.findByText("Bea");
      return app;
    };

    test("its card opens no PIN step that would outlive the account", async () => {
      const app = await waitingRemoval();
      await press("Bea");
      await act(async () => removal.resolve());

      expect(screen.queryByText(PIN_TITLE)).toBeNull();
      expect(openRoutes(app)).toEqual(["index", SHEET]);
      expect(cards()).toEqual(["Ada", "Cyd"]);
    });

    test("the right PIN cannot switch to it", async () => {
      jest.mocked(verifyAccountPIN).mockResolvedValue(true);
      await waitingRemoval();
      await press("Bea");
      if (screen.queryByText(PIN_TITLE)) await enterPIN();

      expect(onAccountSelect).not.toHaveBeenCalled();
    });

    test("its card keeps the focus", async () => {
      await waitingRemoval();
      const focused = preferredCards();
      await press("Bea");

      expect(focused).toEqual([OS === "ios" ? "Bea" : "Ada"]);
      expect(preferredCards()).toEqual(focused);
    });

    test("its card answers again once the removal failed", async () => {
      await waitingRemoval();
      await act(async () => removal.reject(new Error("keychain")));

      await press("Bea", PIN_TITLE);
    });

    test("another account can still be picked", async () => {
      saved = [...EVERY_KIND, ["user-4", "Dan", "none"]];
      const app = await waitingRemoval();
      await press("Dan");

      expect(
        onAccountSelect.mock.calls.map(([{ username }]) => username),
      ).toEqual(["Dan"]);
      expect(openRoutes(app)).toEqual(["index"]);
    });

    test("a second account can be removed, each card waiting for its own", async () => {
      saved = [
        ["user-1", "Ada", "none"],
        ["user-2", "Bea", "pin"],
        ["user-3", "Cyd", "pin"],
      ];
      await waitingRemoval();
      const second = Promise.withResolvers<void>();
      onAccountRemove.mockReturnValueOnce(second.promise);
      await forgetPIN("Cyd", "common.continue");
      await act(async () => second.reject(new Error("keychain")));

      await screen.findByText("Bea");
      await press("Bea");
      expect(screen.queryByText(PIN_TITLE)).toBeNull();
      await act(async () => removal.resolve());
      expect(cards()).toEqual(["Ada", "Cyd"]);
      await press("Cyd", PIN_TITLE);
    });

    test("its card stays inert in a sheet closed and opened again", async () => {
      const app = await waitingRemoval();
      await act(async () => {
        if (OS === "android") pressTVBack();
      });
      if (OS === "ios") await pressMenu();
      expect(openRoutes(app)).toEqual(["index"]);

      await press("Switch user", "Bea");
      await press("Bea");
      expect(screen.queryByText(PIN_TITLE)).toBeNull();
      await act(async () => removal.resolve());
      expect(cards()).toEqual(["Ada", "Cyd"]);
    });
  });

  // The keychain can answer once the sheet was closed and opened again. The
  // same server reached at another address has the same user ids.
  test.each([
    ["the same server", "", "http://jellyfin.test", ["Ada", "Cyd"]],
    ["the root it moved to", "/emby", "http://jellyfin.test", ["Ada", "Cyd"]],
    ["another address", "", "http://other.test", ["Ada", "Bea", "Cyd"]],
  ])(
    "a removal that ends late, over a sheet for %s",
    async (_sheet, prefix, reopened, left) => {
      const removal = Promise.withResolvers<void>();
      onAccountRemove.mockReturnValueOnce(removal.promise);
      await openSheetOn(OS);
      await act(async () => {
        store.set(
          tvUserSwitchModalAtom,
          (sheet) =>
            sheet && { ...sheet, serverUrl: `${sheet.serverUrl}${prefix}` },
        );
      });
      await forgetPIN("Bea", "common.continue");
      await act(async () => {
        store.set(
          tvUserSwitchModalAtom,
          (sheet) => sheet && { ...sheet, serverUrl: reopened },
        );
      });
      await act(async () => removal.resolve());

      await screen.findByText("Ada");
      expect(cards()).toEqual(left);
    },
  );
});
