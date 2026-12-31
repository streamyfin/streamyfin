// Spec for app/(auth)/tv-user-switch-modal.tsx and the hook that opens it. It
// lives here rather than next to the page because Expo Router turns every file
// under app/ into a route. The steps are Android TV's, drawn inside the sheet;
// on Apple TV they have a route: hooks/useTVUserSwitchEntry.test.tsx.
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react-native";
import i18next from "i18next";
import { Provider } from "jotai";
import { initReactI18next } from "react-i18next";
import { Platform, Pressable, Text } from "react-native";
import TVUserSwitchModalPage from "@/app/(auth)/tv-user-switch-modal";
import { TVSheetTiming } from "@/constants/TVSheet";
import { useTVUserSwitchModal } from "@/hooks/useTVUserSwitchModal";
import { pressTVBack } from "@/test-utils/tvBackPress";
import en from "@/translations/en.json";
import { userAtom } from "@/utils/atoms/api";
import { tvUserSwitchModalAtom } from "@/utils/atoms/tvUserSwitchModal";
import {
  type AccountSecurityType,
  type SavedServer,
  type SavedServerAccount,
  verifyAccountPIN,
} from "@/utils/secureCredentials";
import { store } from "@/utils/store";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock("@/utils/secureCredentials", () => ({ verifyAccountPIN: jest.fn() }));
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 20 }),
}));
jest.mock("@/components/tv", () => ({
  useTVFocusAnimation: () => ({ focused: false, animatedStyle: {} }),
}));

beforeAll(() =>
  i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
  }),
);

/** What reached the router and the caller, in order. */
const mockCalls: string[] = [];
const mockRouter = {
  back: jest.fn(() => {
    mockCalls.push("back");
  }),
  push: jest.fn(),
};
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
/** How many times one press fires onPress, to stand for a remote that fires twice. */
let mockSelectFires = 1;
// The real card pulls the TV focus animation and, through it, the whole
// provider tree. The sheet only needs something to press.
const MockUserCard = (props: { username: string; onPress: () => void }) => (
  <Pressable
    onPress={() => {
      for (let fire = 0; fire < mockSelectFires; fire++) props.onPress();
    }}
  >
    <Text>{props.username}</Text>
  </Pressable>
);
jest.mock("@/components/tv/TVUserCard", () => ({
  TVUserCard: (props: { username: string; onPress: () => void }) =>
    MockUserCard(props),
}));

const account = (userId: string, username: string): SavedServerAccount => ({
  userId,
  username,
  securityType: "none",
  savedAt: 0,
});

const onPasswordSubmit = jest
  .fn<Promise<void>, [string, string]>()
  .mockResolvedValue(undefined);
const openSheet = async (securityType: AccountSecurityType = "none") => {
  const { result } = await renderHook(() => useTVUserSwitchModal());
  await act(async () => {
    result.current.showUserSwitchModal(
      {
        address: "http://jellyfin.test",
        name: "Home",
        accounts: [
          account("user-1", "Ada"),
          { ...account("user-2", "Bea"), securityType },
        ],
      } satisfies SavedServer,
      "user-1",
      {
        onPasswordSubmit,
        onAccountRemove: jest.fn(),
        onAccountSelect: (picked) => {
          mockCalls.push(`select ${picked.username}`);
        },
      },
    );
  });
  // The app reads its atoms from this store, through the provider at its root.
  await render(
    <Provider store={store}>
      <TVUserSwitchModalPage />
    </Provider>,
  );
  // The cards mount once the sheet has laid out.
  await act(async () => {
    jest.advanceTimersByTime(TVSheetTiming.contentDelayMs);
  });
};

const back = async () => {
  await act(async () => {
    expect(pressTVBack()).toBe(true);
  });
};

const enterPIN = async () => {
  for (const digit of "1234") {
    await fireEvent.press(screen.getByText(digit));
  }
};

const submitPassword = async (presses = 1) => {
  const login = Promise.withResolvers<void>();
  onPasswordSubmit.mockReturnValueOnce(login.promise);
  await openSheet("password");
  await fireEvent.press(screen.getByText("Bea"));
  const input = screen.getByPlaceholderText(en.login.password_placeholder);
  await fireEvent.changeText(input, "secret");
  await act(async () => {
    for (let i = 0; i < presses; i++) void input.props.onSubmitEditing();
  });
  expect(onPasswordSubmit).toHaveBeenCalledWith("Bea", "secret");
  return { input, login };
};

describe("TV user switch sheet", () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.replaceProperty(Platform, "OS", "android");
    store.set(userAtom, { Id: "user-1", Name: "Ada" });
    mockCalls.length = 0;
    mockSelectFires = 1;
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test.each(["pin", "password"] as const)(
    "Back from %s returns to the cards before another Back closes the route",
    async (securityType) => {
      await openSheet(securityType);
      await fireEvent.press(screen.getByText("Bea"));
      expect(screen.queryByText("Ada")).toBeNull();
      expect(mockCalls).toEqual([]);
      await back();
      expect(screen.getByText("Ada")).toBeTruthy();
      expect(mockCalls).toEqual([]);
      await back();
      expect(mockCalls).toEqual(["back"]);
    },
  );

  test("mounts digit 1 with preferred focus and keeps the pad focusable during verification", async () => {
    const verification = Promise.withResolvers<boolean>();
    jest.mocked(verifyAccountPIN).mockReturnValueOnce(verification.promise);
    await openSheet("pin");
    await fireEvent.press(screen.getByText("Bea"));
    expect(
      screen.getByRole("button", { name: "1" }).props.hasTVPreferredFocus,
    ).toBe(true);
    await enterPIN();
    expect(verifyAccountPIN).toHaveBeenCalledWith(
      "http://jellyfin.test",
      "user-2",
      "1234",
    );
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(11);
    for (const button of buttons) {
      expect(button.props.focusable).toBe(true);
      expect(button.props.disabled).not.toBe(true);
      expect(button.props.accessibilityState?.disabled).not.toBe(true);
    }
    expect(mockCalls).toEqual([]);
    await act(async () => verification.resolve(true));
    expect(mockCalls).toEqual(["select Bea", "back"]);
  });

  test("allows a fresh PIN after a wrong PIN resets", async () => {
    jest
      .mocked(verifyAccountPIN)
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    await openSheet("pin");
    await fireEvent.press(screen.getByText("Bea"));
    await enterPIN();
    expect(mockCalls).toEqual([]);
    await act(async () => {
      jest.advanceTimersByTime(300);
    });
    await enterPIN();
    expect(mockCalls).toEqual(["select Bea", "back"]);
  });

  test("ignores a valid PIN that arrives after returning to the cards", async () => {
    const verification = Promise.withResolvers<boolean>();
    jest.mocked(verifyAccountPIN).mockReturnValueOnce(verification.promise);
    await openSheet("pin");
    await fireEvent.press(screen.getByText("Bea"));
    await enterPIN();
    await back();
    await act(async () => verification.resolve(true));
    expect(mockCalls).toEqual([]);
    expect(screen.getByText("Ada")).toBeTruthy();
  });

  test("keeps a rejected password open and closes once on success", async () => {
    onPasswordSubmit.mockRejectedValueOnce(new Error("invalid password"));
    await openSheet("password");
    await fireEvent.press(screen.getByText("Bea"));
    const input = screen.getByPlaceholderText(en.login.password_placeholder);
    await fireEvent.changeText(input, "wrong");
    await fireEvent.press(screen.getByText(en.login.login_button));
    expect(screen.getByText(en.password.invalid_password)).toBeTruthy();
    expect(mockCalls).toEqual([]);
    await fireEvent.changeText(input, "correct");
    await fireEvent.press(screen.getByText(en.login.login_button));
    expect(onPasswordSubmit).toHaveBeenLastCalledWith("Bea", "correct");
    expect(mockCalls).toEqual(["back"]);
  });

  test.each(["same batch", "while loading"])(
    "a second keyboard submit (%s) leaves the password and loading state intact",
    async (timing) => {
      const { input, login } = await submitPassword(
        timing === "same batch" ? 2 : 1,
      );
      if (timing === "while loading") await fireEvent(input, "submitEditing");
      expect(input.props.value).toBe("secret");
      expect(screen.queryByText(en.login.login_button)).toBeNull();
      expect(onPasswordSubmit).toHaveBeenCalledTimes(1);
      await act(async () => login.resolve());
      expect(mockCalls).toEqual(["back"]);
    },
  );

  test("closes once when a background password login changes the live user after Back", async () => {
    const { login } = await submitPassword();
    await back();
    await act(async () => {
      store.set(userAtom, { Id: "user-1", Name: "Ada updated" });
    });
    expect(screen.getByText("Ada")).toBeTruthy();
    expect(mockCalls).toEqual([]);

    await act(async () => {
      store.set(userAtom, { Id: "user-2", Name: "Bea" });
    });
    expect(store.get(tvUserSwitchModalAtom)).toBeNull();
    expect(mockCalls).toEqual(["back"]);
    await act(async () => login.resolve());
    expect(mockCalls).toEqual(["back"]);
  });

  test("switches to the account, then closes", async () => {
    await openSheet();

    await fireEvent.press(screen.getByText("Bea"));
    expect(mockCalls).toEqual(["select Bea", "back"]);
  });

  // One remote select on Android TV can fire onPress twice in the same JS
  // batch (react-native-tvos#110/#138, see useAppRouter). The switch would run
  // twice and a second router.back() would pop the screen under the sheet.
  test("switches and closes once when one select fires twice", async () => {
    mockSelectFires = 2;
    await openSheet();

    await fireEvent.press(screen.getByText("Bea"));
    expect(mockCalls).toEqual(["select Bea", "back"]);
  });
});
