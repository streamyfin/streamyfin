import { act, renderHook } from "@testing-library/react-native";
import { getDefaultStore, type PrimitiveAtom } from "jotai";
import { Platform } from "react-native";
import { effectiveSettingsAtom } from "@/utils/atoms/settings";
import { useAppLanguage, useShownLanguage } from "./useAppLanguage";

let mockLanguage = "en";
const mockChangeLanguage = jest.fn((language: string) => {
  mockLanguage = language;
  return Promise.resolve();
});
jest.mock("@/i18n", () => ({
  __esModule: true,
  default: {
    get language() {
      return mockLanguage;
    },
    changeLanguage: (language: string) => mockChangeLanguage(language),
    t: (key: string) => key,
  },
}));
const mockChannels = jest.fn((..._args: unknown[]) => Promise.resolve());
jest.mock("@/utils/notificationChannels", () => ({
  createNotificationChannels: (...args: unknown[]) => mockChannels(...args),
}));
const mockCategories = jest.fn((..._args: unknown[]) => Promise.resolve());
jest.mock("@/utils/notificationActions", () => ({
  registerNotificationCategories: (...args: unknown[]) =>
    mockCategories(...args),
}));
const mockLabels = jest.fn();
jest.mock("@/utils/playbackLabels", () => ({
  sendPlaybackLabels: (...args: unknown[]) => mockLabels(...args),
}));
const mockInvalidate = jest.fn();
jest.mock("@/utils/query/networkAwareInvalidate", () => ({
  invalidateQueriesWhenOnline: (...args: unknown[]) => mockInvalidate(...args),
}));
jest.mock("@/utils/atoms/settings", () => ({
  effectiveSettingsAtom: jest.requireActual("jotai").atom({}),
}));

// The phone's own language, and who is told when it changes.
let mockLocale = { languageTag: "en-US" };
const mockLocaleListeners = new Set<() => void>();
jest.mock("expo-localization", () => {
  const { useEffect, useReducer } =
    jest.requireActual<typeof import("react")>("react");
  return {
    getLocales: () => [mockLocale],
    useLocales: () => {
      const [, changed] = useReducer((count: number) => count + 1, 0);
      useEffect(() => {
        mockLocaleListeners.add(changed);
        return () => void mockLocaleListeners.delete(changed);
      }, []);
      return [mockLocale];
    },
  };
});

const queryClient = {} as never;
const notifications = {} as never;
const settled = () => new Promise((resolve) => setImmediate(resolve));

const run = async (language: string, settingsLoaded: boolean) => {
  await renderHook(() =>
    useAppLanguage(language, settingsLoaded, queryClient, notifications),
  );
  await settled();
};

describe("the app's language", () => {
  beforeEach(() => {
    mockLanguage = "en";
    jest.clearAllMocks();
    jest.replaceProperty(Platform, "OS", "android");
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(false);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test("waits for the stored settings before anything", async () => {
    await run("fr", false);

    expect(mockChangeLanguage).not.toHaveBeenCalled();
    expect(mockChannels).not.toHaveBeenCalled();
    expect(mockCategories).not.toHaveBeenCalled();
  });

  // i18n starts in the stored language, so the first hydrated run changes
  // nothing, and the channels and buttons were still never named.
  test("names the channels and buttons when it is already the stored one", async () => {
    mockLanguage = "fr";
    await run("fr", true);

    expect(mockChangeLanguage).not.toHaveBeenCalled();
    expect(mockInvalidate).not.toHaveBeenCalled();
    expect(mockChannels).toHaveBeenCalledTimes(1);
    expect(mockCategories).toHaveBeenCalledTimes(1);
  });

  test("follows a new one, refetches what was asked in the old one, and names everything in it", async () => {
    await run("fr", true);

    expect(mockChangeLanguage).toHaveBeenCalledWith("fr");
    expect(mockInvalidate).toHaveBeenCalledWith(queryClient, {});
    expect(mockChannels).toHaveBeenCalledWith(
      notifications,
      expect.any(Function),
    );
    expect(mockCategories).toHaveBeenCalledWith(
      notifications,
      expect.any(Function),
    );
    expect(mockLabels).toHaveBeenCalledTimes(1);
  });

  test("on iOS names the buttons, which have no channel there", async () => {
    jest.replaceProperty(Platform, "OS", "ios");
    await run("en", true);

    expect(mockChannels).not.toHaveBeenCalled();
    expect(mockCategories).toHaveBeenCalledTimes(1);
  });

  test("on a TV only follows it, with no notification to name", async () => {
    jest.spyOn(Platform, "isTV", "get").mockReturnValue(true);
    await run("fr", true);

    expect(mockChangeLanguage).toHaveBeenCalledWith("fr");
    expect(mockInvalidate).toHaveBeenCalledTimes(1);
    expect(mockChannels).not.toHaveBeenCalled();
    expect(mockCategories).not.toHaveBeenCalled();
    // The player of a TV has a media session too.
    expect(mockLabels).toHaveBeenCalledTimes(1);
  });
});

describe("the language to show the app in", () => {
  const settings = effectiveSettingsAtom as unknown as PrimitiveAtom<{
    preferedLanguage?: string;
  }>;
  const setPhoneTo = (languageTag: string) =>
    act(async () => {
      mockLocale = { languageTag };
      for (const changed of mockLocaleListeners) changed();
    });

  beforeEach(() => {
    mockLocale = { languageTag: "en-US" };
    getDefaultStore().set(settings, {});
  });

  // Android keeps the app running through a change of the phone's language.
  test("follows the phone when its language changes while the app runs", async () => {
    const { result } = await renderHook(() => useShownLanguage());
    expect(result.current).toBe("en");
    await setPhoneTo("fr-FR");
    expect(result.current).toBe("fr");
  });

  test("stays in the language picked in the settings", async () => {
    getDefaultStore().set(settings, { preferedLanguage: "de" });
    const { result } = await renderHook(() => useShownLanguage());
    await setPhoneTo("fr-FR");
    expect(result.current).toBe("de");
  });

  test("ignores the other settings", async () => {
    let renders = 0;
    await renderHook(() => {
      renders += 1;
      return useShownLanguage();
    });
    const before = renders;
    await act(async () =>
      getDefaultStore().set(settings, { showCustomMenuLinks: true } as never),
    );
    expect(renders).toBe(before);
  });
});
