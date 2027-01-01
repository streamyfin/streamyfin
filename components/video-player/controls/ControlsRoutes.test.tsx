// The TV's Classic controls and the sheets they open, on real routes: what is
// left in the stack is the router's answer.
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { router, Stack, useLocalSearchParams } from "expo-router";
import {
  act,
  fireEvent,
  renderRouter,
  screen,
} from "expo-router/testing-library";
import { Provider } from "jotai";
import { createRef, useEffect, useRef } from "react";
import { Text } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import TVOptionModal from "@/app/(auth)/tv-option-modal";
import { Controls as TVControls } from "@/components/video-player/controls/Controls.tv";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { TVSheetTiming } from "@/constants/TVSheet";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { makeSharedValue } from "@/test-utils/reanimated";
import { openRoutes, pressMenu } from "@/test-utils/tvModalRoutes";
import { userAtom } from "@/utils/atoms/api";
import { defaultValues, settingsAtom } from "@/utils/atoms/settings";
import { tvOptionModalAtom } from "@/utils/atoms/tvOptionModal";
import { useStopBeforeLeaving } from "@/utils/directPlayer/playerPage";
import {
  recordStillWatchingAutoplay,
  resetStillWatchingSession,
} from "@/utils/stillWatching";
import { store } from "@/utils/store";

// The unit config maps expo-router to a stub with no navigators, and this
// spec renders real routes: it takes the package itself, which loads in Jest.
jest.mock("expo-router", () => {
  // The router reports a held removal from a layout effect on a device, before
  // the player takes the focus, and after it in Node, which this tells apart.
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { product: "ReactNative" },
  });
  return jest.requireActual("expo-router/build/index");
});
// The router's testing library puts this one in for react-native-reanimated.
jest.mock(
  "react-native-reanimated/mock",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock("@/providers/JellyfinProvider", () =>
  jest.requireActual("@/test-utils/realSessionAtoms"),
);
jest.mock("@/constants/TVTypography", () => ({
  useScaledTVTypography: () => ({ heading: 30, body: 20, callout: 18 }),
  useTVTextGrowth: () => 1,
}));
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({
    pauseInactivityTimer: () => {},
    resumeInactivityTimer: () => {},
    resetInactivityTimer: () => {},
  }),
}));
jest.mock("@/providers/OfflineModeProvider", () => ({
  useOfflineMode: () => false,
}));
jest.mock(
  "@/providers/DownloadProvider",
  () => jest.requireActual("@/test-utils/appProviders").downloadModule,
);
jest.mock(
  "@/providers/NetworkStatusProvider",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock("@/hooks/useServerVersion", () => ({
  useServerVersion: () => undefined,
}));
jest.mock("@/components/video-player/controls/contexts/VideoContext", () => ({
  useVideoContext: () => ({ subtitleTracks: [], audioTracks: [] }),
}));
jest.mock("@/modules", () => ({}));
jest.mock("@expo/vector-icons", () => ({
  Ionicons: ({ name }: { name: string }) =>
    jest
      .requireActual("react")
      .createElement(jest.requireActual("react-native").Text, null, name),
}));

const PLAYER = "(auth)/player";
const SHEET = "(auth)/tv-option-modal";
const RUNTIME_MS = 1_440_000;
const MINUTE = 60_000;

const audio = { Type: "Audio" as const, Index: 1, DisplayTitle: "English" };
const episode = (Id: string): BaseItemDto => ({
  Id,
  Name: Id,
  Type: "Episode",
  SeriesId: "series-1",
  RunTimeTicks: (RUNTIME_MS / 1000) * JELLYFIN_TICKS_PER_SECOND,
  MediaSources: [{ Id: `${Id}-source`, MediaStreams: [audio] }],
});

const progress = makeSharedValue(0);
const mockSetShowControls = jest.fn();
/** Every stream a player page opened, in order. */
const opened: string[] = [];
const menuPressRef = createRef<() => void>();

/** The player page (app/(auth)/player/direct-player.tsx), down to its controls. */
function PlayerPage() {
  const { itemId, bitrateValue } = useLocalSearchParams<{
    itemId: string;
    bitrateValue?: string;
  }>();
  const isStoppedRef = useRef(false);
  useStopBeforeLeaving(
    useRef(() => {
      isStoppedRef.current = true;
    }),
    isStoppedRef,
  );
  useEffect(() => {
    opened.push(bitrateValue ? `${itemId}@${bitrateValue}` : itemId);
  }, [itemId, bitrateValue]);
  return (
    <TVControls
      item={episode(itemId)}
      onBitrateChange={(bitrate) =>
        router.replace(
          `/player/direct-player?itemId=${itemId}&bitrateValue=${bitrate}`,
        )
      }
      nextItem={episode("ep2")}
      mediaSource={episode("ep1").MediaSources?.[0]}
      isPlaying
      showControls
      setShowControls={mockSetShowControls}
      menuPressRef={menuPressRef}
      togglePlay={() => {}}
      play={() => {}}
      pause={() => {}}
      seek={() => {}}
      progress={progress as unknown as SharedValue<number>}
      isSeeking={makeSharedValue(false) as unknown as SharedValue<boolean>}
      cacheProgress={makeSharedValue(0) as unknown as SharedValue<number>}
    />
  );
}

const renderApp = () =>
  renderRouter({
    _layout: () => (
      <QueryWrapper>
        <Provider store={store}>
          <Stack>
            <Stack.Screen
              name={SHEET}
              options={{ presentation: "transparentModal" }}
            />
          </Stack>
        </Provider>
      </QueryWrapper>
    ),
    index: () => {
      const { router } = require("expo-router");
      return (
        <Text onPress={() => router.push("/player/direct-player?itemId=ep1")}>
          Play
        </Text>
      );
    },
    [`${PLAYER}/_layout`]: () => <Stack />,
    [`${PLAYER}/direct-player`]: PlayerPage,
    [SHEET]: TVOptionModal,
  });

/** The router's testing library runs on fake timers. */
const settle = () => act(async () => jest.advanceTimersByTime(0));

/**
 * Menu as a sheet comes up: UIKit still has the player on top, and takes it
 * away from under the sheet.
 */
const pressMenuUnderTheSheet = async () => {
  const player = screen.container.queryAll(
    (node) => typeof node.props.onNativeDismissCancelled === "function",
  )[1];
  await act(async () => {
    player.props.onNativeDismissCancelled({ nativeEvent: { dismissCount: 1 } });
  });
  await settle();
};

const play = async () => {
  store.set(settingsAtom, defaultValues);
  progress.value = 0;
  opened.length = 0;
  const app = await renderApp();
  await fireEvent.press(screen.getByText("Play"));
  await settle();
  return app;
};
const to = (ms: number) =>
  act(async () => {
    progress.value = ms;
  });
/** The question at the end of an episode, up over the player. */
const ask = async () => {
  resetStillWatchingSession(Date.now() - 91 * MINUTE);
  for (let i = 0; i < 3; i++) recordStillWatchingAutoplay();
  const app = await play();
  await to(MINUTE);
  await to(RUNTIME_MS - 9_000);
  await to(RUNTIME_MS - 1_000);
  await settle();
  expect(openRoutes(app)).toEqual(["index", PLAYER, SHEET]);
  return app;
};

beforeEach(() => {
  // Signed out, a sheet opens on a route of its own.
  store.set(userAtom, { Id: "user" });
});

afterEach(() => {
  store.set(userAtom, null);
  store.set(settingsAtom, null);
  store.set(tvOptionModalAtom, null);
});

test("a track sheet leaves with the player Menu took from under it", async () => {
  const app = await play();
  await fireEvent.press(screen.getByText("volume-high"));
  await settle();
  expect(openRoutes(app)).toEqual(["index", PLAYER, SHEET]);
  await pressMenuUnderTheSheet();

  expect(openRoutes(app)).toEqual(["index"]);
});

test("so does the Still watching? question", async () => {
  const app = await ask();
  await pressMenuUnderTheSheet();

  expect(openRoutes(app)).toEqual(["index"]);
});

// The replace of a player that is gone took the page behind it, and left a
// player with nothing under it for Menu to go back to.
test("its answer starts no episode once the player is gone", async () => {
  const app = await ask();
  const question = store.get(tvOptionModalAtom);
  await pressMenuUnderTheSheet();
  // Still up only if it outlived the player.
  if (openRoutes(app).includes(SHEET)) await pressMenu();
  await act(async () => question?.onSelect(true));
  await settle();

  expect(openRoutes(app)).toEqual(["index"]);
});

test("Menu on a sheet leaves the player under it", async () => {
  const app = await play();
  await fireEvent.press(screen.getByText("volume-high"));
  await settle();
  await pressMenu();
  await settle();

  expect(openRoutes(app)).toEqual(["index", PLAYER]);
});

test("Menu handed over by the video view hides the controls and stays", async () => {
  const app = await play();
  mockSetShowControls.mockClear();
  await act(async () => menuPressRef.current?.());
  await settle();

  expect(mockSetShowControls.mock.calls).toEqual([[false]]);
  expect(openRoutes(app)).toEqual(["index", PLAYER]);
});

/** Picks a card of the sheet that is up, once it has drawn them. */
const choose = async (label: string) => {
  await act(async () => jest.advanceTimersByTime(TVSheetTiming.contentDelayMs));
  await fireEvent.press(screen.getByText(label));
  await settle();
};

// The sheet closes and the player is replaced in the same render: the page took
// the focus already stopped, went back on it, and the new one never came up.
test("Continue watching plays the next episode in the player's place", async () => {
  const app = await ask();
  await choose("player.continue_watching");

  expect(openRoutes(app)).toEqual(["index", PLAYER]);
  expect(opened).toEqual(["ep1", "ep2"]);
});

test("a quality picked in its sheet plays in the player's place", async () => {
  const app = await play();
  await fireEvent.press(screen.getByText("speedometer"));
  await settle();
  expect(openRoutes(app)).toEqual(["index", PLAYER, SHEET]);
  await choose("Max");

  expect(openRoutes(app)).toEqual(["index", PLAYER]);
  expect(opened).toEqual(["ep1", "ep1@max"]);
});
