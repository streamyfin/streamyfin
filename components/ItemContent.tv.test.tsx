import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { ItemContentTV } from "@/components/ItemContent.tv";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock(
  "@/hooks/useAppRouter",
  () => jest.requireActual("@/test-utils/stubModules").appRouterModule,
);
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/providers/GlobalModalProvider",
  () => jest.requireActual("@/test-utils/appProviders").globalModalModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock("@/providers/NativePlayerProvider", () => ({
  useNativePlayer: () => ({ presentFromRequest: async () => false }),
}));
jest.mock("@/providers/SyncPlayProvider", () => ({
  useSyncPlay: () => ({ enabled: false, playlist: [] }),
}));
jest.mock("@/modules/mpv-player", () => ({
  isNativePlayerPresented: () => false,
}));
jest.mock("@/hooks/useTVThemeMusic", () => ({ useTVThemeMusic: () => {} }));
jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
jest.mock("react-native-image-colors", () => ({
  getColors: async () => ({ platform: "ios", detail: "#000", primary: "#fff" }),
}));

// react-test-renderer has no native view behind TVFocusGuideView.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

const api = getDefaultStore().get(apiAtom) as ReturnType<typeof makeApi>;

const renderEpisode = async (
  ParentIndexNumber: number | null | undefined,
  IndexNumber: number | null | undefined,
) => {
  api.mock.reset();
  api.mock.onGet().reply(200, { Items: [] });
  const episode: BaseItemDto = {
    Id: "episode-1",
    Type: "Episode",
    Name: "The Episode",
    SeriesName: "Example Show",
    ParentIndexNumber,
    IndexNumber,
  };
  await render(<ItemContentTV item={episode} />, { wrapper: QueryWrapper });
};

// An episode of a "Season Unknown" has no season number: the page read
// "S E1100 · The Episode".
test.each([
  ["both numbers", 1, 2, "S1 E2 · The Episode"],
  ["a special", 0, 2, "S0 E2 · The Episode"],
  ["no season", undefined, 1100, "E1100 · The Episode"],
  ["a null season", null, 1100, "E1100 · The Episode"],
])(
  "the page of an episode with %s names it",
  async (_name, season, episode, expected) => {
    await renderEpisode(season, episode);

    expect(await screen.findByText(expected)).toBeTruthy();
  },
);

test.each([
  ["no episode", 1, undefined],
  ["neither", undefined, undefined],
])(
  "the page of an episode with %s gives its name alone",
  async (_name, season, episode) => {
    await renderEpisode(season, episode);

    expect((await screen.findAllByText("The Episode")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText(/· The Episode/)).toBeNull();
  },
);
