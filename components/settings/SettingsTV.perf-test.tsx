import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import SettingsTV from "@/app/(auth)/(tabs)/(more)/settings.tv";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { store as tvStore } from "@/utils/store";

// The provider's sign in and server list are the session's own; the page
// needs the context value and the cache-bump atom it writes.
const mockUseJellyfin = () => ({
  logout: jest.fn(),
  loginWithSavedCredential: jest.fn(async () => false),
  loginWithPassword: jest.fn(async () => false),
});
jest.mock("@/providers/JellyfinProvider", () => ({
  ...jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
  cacheVersionAtom: jest.requireActual("jotai").atom(0),
  useJellyfin: () => mockUseJellyfin(),
}));
// The syncplay section and its toggle draw while a group is possible.
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ available: true }),
}));
// The network-aware query client reads netinfo; the package's own mock.
jest.mock("@react-native-community/netinfo", () =>
  jest.requireActual("@react-native-community/netinfo/jest/netinfo-mock.js"),
);
// The saved-server list is the keychain's; an empty one hides switching.
jest.mock("@/utils/secureCredentials", () => ({
  getPreviousServers: () => [],
}));
// Cache clearing only runs inside the alert handler.
jest.mock("expo-file-system", () => ({
  Directory: class {},
  Paths: { cache: "/cache" },
}));
jest.mock(
  "@/providers/AudioStorage",
  () => jest.requireActual("@/test-utils/music").audioStorageModule,
);
jest.mock("@/utils/topshelf/cache", () => ({
  clearTopShelfCacheSafely: jest.fn(),
}));
// The glass poster sits under rows that carry it; a settings row has none.
jest.mock("@/modules/glass-poster", () => ({
  GlassPosterView: () => null,
  isGlassEffectAvailable: () => false,
}));

const openOptionModal = async (label: string) => {
  await act(async () => {
    for (const node of screen.getAllByText(label)) {
      try {
        fireEvent.press(node);
      } catch {}
    }
  });
};

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

describe("SettingsTV Performance", () => {
  test("mounts the settings sections and toggles settings options", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<SettingsTV />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        await screen.findByText("Ask to resume or start over");
        await flushQueries();

        // Plain toggles flip the setting on the settings atom and redraw
        // every row that reads it.
        await act(async () => {
          fireEvent.press(screen.getByText("Ask to resume or start over"));
        });
        await act(async () => {
          fireEvent.press(screen.getByText("Confirm before stopping playback"));
        });
        // SyncPlay's toggle shows because the mocked hook reports available.
        await act(async () => {
          fireEvent.press(screen.getByText("Don't wait for this device"));
        });

        // An option row opens the TV option modal on the imperative store;
        // choosing writes the setting.
        await openOptionModal("Inactivity timeout");
        const modal = tvStore.get(tvOptionModalAtom);
        if (!modal) throw new Error("tvOptionModalAtom stayed empty");
        await act(async () => {
          modal.onSelect(modal.options[0].value);
        });
      },
    });
  });
});
