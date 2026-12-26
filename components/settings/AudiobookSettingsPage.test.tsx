import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import i18n from "i18next";
import { getDefaultStore } from "jotai";
import type React from "react";
import { initReactI18next } from "react-i18next";
import { Alert, type AlertButton } from "react-native";
import { clearMmkv } from "@/test-utils/mmkv";
import { stubReactNative } from "@/test-utils/reactNative";
import en from "@/translations/en.json";
import { userAtom } from "@/utils/atoms/api";
import type { Settings } from "@/utils/atoms/settings";
import { bookFromParts } from "@/utils/audiobooks/books";
import {
  getDownloadedBooks,
  registerDownloadedBook,
} from "@/utils/audiobooks/storage";
import { storage } from "@/utils/mmkv";
import { rowsOf } from "@/utils/settings/layout";
import type { SettingKey } from "@/utils/settings/types";
import { SETTINGS_KEY } from "@/utils/storedSettings";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/utils/atoms/api",
  () => jest.requireActual("@/test-utils/jellyfinProvider").apiAtomsModule,
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: false }),
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: () => undefined,
    hideModal: () => undefined,
    isVisible: false,
  }),
}));
// The files go through the background downloader's native module; what the
// page owns is which books it asks to delete.
const mockDeleteBookDownload = jest.fn(async (book: { id: string }) => {
  jest
    .requireActual("@/utils/audiobooks/storage")
    .unregisterDownloadedBook(book.id);
});
jest.mock("@/utils/audiobooks/downloads", () => ({
  deleteBookDownload: (book: { id: string }) => mockDeleteBookDownload(book),
}));

// An iPhone. Required after the platform is set: settings.ts reads it at load.
stubReactNative({ OS: "ios", isTV: false });
const { defaultValues, pluginSettingsAtom, settingsAtom } =
  require("@/utils/atoms/settings") as typeof import("@/utils/atoms/settings");
const AudiobookSettingsPage = (
  require("@/app/(auth)/(tabs)/(more)/settings/audiobooks/index") as {
    default: React.ComponentType;
  }
).default;

const store = getDefaultStore();

beforeAll(() =>
  i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  }),
);

beforeEach(() => {
  clearMmkv();
  jest.clearAllMocks();
  store.set(settingsAtom, { ...defaultValues });
  store.set(pluginSettingsAtom, undefined);
  store.set(userAtom, { Id: "user", ServerId: "server" });
});

afterEach(() => {
  jest.restoreAllMocks();
  store.set(settingsAtom, null);
  store.set(pluginSettingsAtom, undefined);
});

const book = (id: string, serverId = "server") =>
  bookFromParts([
    {
      Id: id,
      Name: id,
      Type: "AudioBook",
      ServerId: serverId,
      ParentId: "folder",
    } satisfies BaseItemDto,
  ]);
const stored = (): Partial<Settings> =>
  JSON.parse(storage.getString(SETTINGS_KEY) ?? "{}");
const rowOf = (id: string) => within(screen.getByTestId(`setting-row-${id}`));

// The page used to be drawn by hand (#2532); it is drawn from the layout now,
// after Music, as on develop and in the plugin's form (S47).
describe("AudiobookSettingsPage", () => {
  it("draws every row the layout gives it, the downloaded books included", async () => {
    await render(<AudiobookSettingsPage />);

    const rows = rowsOf("audiobooks", "ios");
    expect(rows).toContain("audiobook-downloads");
    for (const row of rows) {
      expect(screen.getByTestId(`setting-row-${row}`)).toBeTruthy();
    }
  });

  it("shows the skip intervals and speed chosen", async () => {
    store.set(settingsAtom, { ...defaultValues, audiobookPlaybackRate: 1.25 });
    await render(<AudiobookSettingsPage />);

    // The current choice, on the row and in its menu.
    expect(rowOf("audiobookSkipBackSeconds").getAllByText("15 s")).toHaveLength(
      2,
    );
    expect(
      rowOf("audiobookSkipForwardSeconds").getAllByText("30 s"),
    ).toHaveLength(2);
    expect(rowOf("audiobookPlaybackRate").getAllByText("1.25x")).toHaveLength(
      2,
    );
  });

  it("saves the interval picked", async () => {
    await render(<AudiobookSettingsPage />);

    await fireEvent.press(
      rowOf("audiobookSkipBackSeconds").getByRole("menuitem", {
        name: "45 s",
      }),
    );

    expect(stored().audiobookSkipBackSeconds).toBe(45);
  });

  // develop's page greyed each row its own lock names, and the others stayed free.
  it.each<SettingKey>([
    "audiobookSkipBackSeconds",
    "audiobookAutoRewind",
    "audiobookCacheNextPart",
  ])("greys %s once locked, and only it", async (key) => {
    store.set(pluginSettingsAtom, {
      [key]: { locked: true, value: defaultValues[key] },
    } as never);
    await render(<AudiobookSettingsPage />);

    expect(
      screen.getAllByText(en.home.settings.disabled_by_admin),
    ).toHaveLength(1);
    expect(
      rowOf(key).getByText(en.home.settings.disabled_by_admin),
    ).toBeTruthy();
  });

  it("deletes this server's downloaded books once confirmed", async () => {
    registerDownloadedBook(book("mine"));
    registerDownloadedBook(book("theirs", "other-server"));
    const alert = jest.spyOn(Alert, "alert");
    await render(<AudiobookSettingsPage />);

    expect(rowOf("audiobook-downloads").getByText("1 book")).toBeTruthy();
    await fireEvent.press(screen.getByText("Delete downloaded audiobooks"));
    const buttons = alert.mock.calls[0][2] as AlertButton[];
    await act(async () => {
      await buttons
        .find((button) => button.style === "destructive")
        ?.onPress?.();
    });

    expect(mockDeleteBookDownload).toHaveBeenCalledTimes(1);
    expect(mockDeleteBookDownload.mock.calls[0][0].id).toBe("mine");
    expect(getDownloadedBooks(null).map((entry) => entry.book.id)).toEqual([
      "theirs",
    ]);
    expect(rowOf("audiobook-downloads").getByText("0 books")).toBeTruthy();
  });

  // Reported on #2532 by CodeRabbit.
  const confirmDelete = async () => {
    const alert = jest.spyOn(Alert, "alert");
    await fireEvent.press(screen.getByText("Delete downloaded audiobooks"));
    const buttons = (alert.mock.calls[0]?.[2] ?? []) as AlertButton[];
    await act(async () => {
      await buttons
        .find((button) => button.style === "destructive")
        ?.onPress?.();
    });
  };

  it("deletes nothing for a user it cannot tie to a server", async () => {
    store.set(userAtom, { Id: "user" });
    registerDownloadedBook(book("mine"));
    registerDownloadedBook(book("theirs", "other-server"));
    await render(<AudiobookSettingsPage />);

    expect(rowOf("audiobook-downloads").getByText("0 books")).toBeTruthy();
    await confirmDelete();

    expect(mockDeleteBookDownload).not.toHaveBeenCalled();
    expect(getDownloadedBooks(null)).toHaveLength(2);
  });

  it("counts what is left when a deletion fails", async () => {
    registerDownloadedBook(book("bad"));
    registerDownloadedBook(book("good"));
    mockDeleteBookDownload.mockImplementationOnce(async () => {
      throw new Error("in use");
    });
    await render(<AudiobookSettingsPage />);

    await confirmDelete();

    expect(mockDeleteBookDownload).toHaveBeenCalledTimes(2);
    expect(rowOf("audiobook-downloads").getByText("1 book")).toBeTruthy();
  });

  it("counts a book downloaded while the page is open", async () => {
    registerDownloadedBook(book("first"));
    await render(<AudiobookSettingsPage />);
    expect(rowOf("audiobook-downloads").getByText("1 book")).toBeTruthy();

    await act(async () => registerDownloadedBook(book("second")));

    expect(rowOf("audiobook-downloads").getByText("2 books")).toBeTruthy();
  });
});
