import "@/augmentations";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  act,
  fireEvent,
  render as renderScreen,
  screen,
} from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ReactElement } from "react";
import { Text } from "react-native";
import { toast } from "sonner-native";
import type { JobStatus } from "@/providers/Downloads/types";
import { userAtom } from "@/providers/JellyfinProvider";
import { clearMmkv } from "@/test-utils/mmkv";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { queueAtom } from "@/utils/atoms/queue";
import type { Settings } from "@/utils/atoms/settings";
import {
  type DownloadChoice,
  seriesDownloadChoices,
} from "@/utils/downloads/seriesDownloadChoices";
import { getDownloadDecision } from "@/utils/jellyfin/media/downloadDecision";
import { getDownloadStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import { rememberSeriesTrack } from "@/utils/seriesTrackMemory";
import {
  DownloadItems,
  DownloadPageItem,
  DownloadSingleItem,
} from "./DownloadItem";
import { DownloadCard } from "./downloads/DownloadCard";
import type { OptionGroup } from "./PlatformDropdown";

const mockStartBackgroundDownload = jest.fn();
const mockPush = jest.fn();
// A track the server gave no title is named by its number alone.
jest.mock("react-i18next", () => {
  const t = (key: string, options?: { number?: number }) =>
    key === "common.track_number" ? `Track ${options?.number}` : key;
  return { useTranslation: () => ({ t, i18n: { language: "en-US" } }) };
});
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: mockPush }),
}));
let mockDownloadedItems: { item: BaseItemDto }[] = [];
let mockSettings: Partial<Settings> | null = null;
let mockProcesses: { item: BaseItemDto; progress: number }[] = [];
let mockIconMounts: Record<string, number> = {};
// The icons on screen now, by name: a remount and a vanished icon both show.
let mockIconsShown: Record<string, number> = {};

jest.mock("@/providers/DownloadProvider", () => ({
  useDownload: () => ({
    processes: mockProcesses,
    downloadedItems: mockDownloadedItems,
    startBackgroundDownload: mockStartBackgroundDownload,
  }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom({ basePath: "http://server", accessToken: "token" }),
    userAtom: atom({
      Id: "user-1",
      Policy: { EnableContentDownloading: true },
    }),
  };
});
jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: mockSettings }),
}));
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getDownloadStreamUrl: jest.fn(),
}));
jest.mock("@/utils/jellyfin/media/downloadDecision");
// `t` answers with its key alone, which would hide what an estimate says.
jest.mock("@/utils/downloadSize", () => {
  const actual = jest.requireActual("@/utils/downloadSize");
  const about = (_key: string, { size }: { size: string }) => `≈ ${size}`;
  return {
    ...actual,
    downloadSizeLabel: (_t: unknown, size: unknown) =>
      actual.downloadSizeLabel(about, size),
  };
});
jest.mock("@/hooks/useNetworkAwareQueryClient", () => ({
  useNetworkAwareQueryClient: () => ({ invalidateQueries: jest.fn() }),
}));
// The header button, as something a spec can press to open the sheet.
jest.mock("./RoundButton", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    RoundButton: ({
      onPress,
      disabled,
      children,
    }: {
      onPress: () => void;
      disabled?: boolean;
      children?: React.ReactNode;
    }) => (
      <View>
        <Text disabled={disabled} onPress={disabled ? undefined : onPress}>
          open-download-sheet
        </Text>
        {children}
      </View>
    ),
  };
});
// The library's modal never reports being dismissed; keep its props so a spec
// can close it the way a swipe or the backdrop does.
let mockSheetProps: { onDismiss?: () => void } = {};
// Every sheet on screen, in mounting order, for specs that open more than one.
let mockSheetPropsByMount: { onDismiss?: () => void }[] = [];
jest.mock("@gorhom/bottom-sheet", () => {
  const actual = jest.requireActual("@/test-utils/bottomSheetModule");
  const { forwardRef, createElement, useState } = jest.requireActual("react");
  return {
    ...actual,
    BottomSheetFooter: ({ children }: { children: React.ReactNode }) =>
      children,
    BottomSheetHandle: () => null,
    BottomSheetModal: forwardRef(
      (
        props: {
          onDismiss?: () => void;
          handleComponent?: React.FC;
          footerComponent?: React.FC;
        },
        ref: unknown,
      ) => {
        const [mount] = useState(() => mockSheetPropsByMount.length);
        mockSheetPropsByMount[mount] = props;
        mockSheetProps = props;
        // The library's double leaves both of these out.
        return [
          props.handleComponent &&
            createElement(props.handleComponent, { key: "handle" }),
          createElement(actual.BottomSheetModal, {
            ...props,
            ref,
            key: "sheet",
          }),
          props.footerComponent &&
            createElement(props.footerComponent, { key: "footer" }),
        ];
      },
    ),
  };
});
// The episode list scrolls through gesture handler's ScrollView, which needs a
// root view; a plain one stands in for it.
jest.mock("react-native-gesture-handler", () => ({
  ...jest.requireActual("@/test-utils/gestureHandler").gestureHandlerModule,
  ScrollView: jest.requireActual("react-native").ScrollView,
  TouchableOpacity: jest.requireActual("react-native").TouchableOpacity,
}));
jest.mock("@/components/common/HeaderIcon", () => ({
  HeaderIcon: ({ name }: { name: string }) => {
    const { useEffect } = jest.requireActual("react");
    useEffect(() => {
      mockIconMounts[name] = (mockIconMounts[name] ?? 0) + 1;
      mockIconsShown[name] = (mockIconsShown[name] ?? 0) + 1;
      return () => {
        mockIconsShown[name] -= 1;
      };
    }, []);
    return null;
  },
}));
// The real module needs the native worklets runtime. The double lets the ring
// render for real, with its animation landing at once.
jest.mock("react-native-reanimated", () => ({
  ...jest.requireActual("@/test-utils/reanimated").reanimatedModule,
  __esModule: true,
}));
// Lists the options instead of a menu to open, so a spec can see what a
// selector offers and pick from it.
jest.mock("./PlatformDropdown", () => {
  const { Text, View } = jest.requireActual("react-native");
  return {
    PlatformDropdown: ({
      groups,
      title,
      accessibilityValue,
    }: {
      groups: OptionGroup[];
      title: string;
      accessibilityValue?: string;
    }) => (
      <>
        <View
          testID={`${title} value`}
          accessibilityLabel={accessibilityValue}
        />
        {groups.flatMap((group) =>
          group.options.map((option) => (
            <Text
              key={option.label}
              onPress={"onPress" in option ? option.onPress : undefined}
            >
              {option.label}
            </Text>
          )),
        )}
      </>
    ),
  };
});

const MEDIA_SOURCE = { Id: "source-1", MediaStreams: [] };

/** The sheet asks React Query whether each download will be transcoded. */
const render = (ui: ReactElement) =>
  renderScreen(ui, { wrapper: QueryWrapper });

/** Opens the sheet the way the header button does. */
const openSheet = async () => {
  await fireEvent.press(screen.getByText("open-download-sheet"));
};

// Chapters are present so the download does not go and fetch the item again.
const MOVIE: BaseItemDto = {
  Id: "movie-1",
  Type: "Movie",
  Name: "Movie",
  Chapters: [],
  MediaSources: [MEDIA_SOURCE],
};

// The server lists media sources for what it can play only, so a folder
// comes back without the field.
const FOLDER: BaseItemDto = {
  Id: "folder-1",
  Type: "Folder",
  Name: "Holiday",
  Chapters: [],
};

/** An episode whose source and default tracks are told apart by its number. */
const episode = (number: number): BaseItemDto => ({
  Id: `episode-${number}`,
  Type: "Episode",
  Name: `Episode ${number}`,
  Chapters: [],
  MediaSources: [
    {
      Id: `source-${number}`,
      DefaultAudioStreamIndex: number,
      DefaultSubtitleStreamIndex: number + 10,
      MediaStreams: [],
    },
  ],
});

type HostView = NonNullable<ReturnType<typeof screen.toJSON>>;

/** The native views of a type in what is on screen, in drawing order. */
const hostViews = (type: string) => {
  const found: HostView[] = [];
  const visit = (node: HostView | string | null) => {
    if (!node || typeof node === "string") return;
    if (node.type === type) found.push(node);
    node.children?.forEach(visit);
  };
  visit(screen.toJSON());
  return found;
};

/** Every text a native view holds, in drawing order. */
const textIn = (node: HostView | string): string[] =>
  typeof node === "string" ? [node] : (node.children ?? []).flatMap(textIn);

/** What a row of the sheet is set to, with the line under its title. */
const settingOf = (title: string) =>
  screen.getByTestId(`${title} value`).props.accessibilityLabel;

/** The size a season or an episode would come down with, by the quality row. */
const sizeShown = () => settingOf("item_card.quality").split(" · ")[1];

const renderSeasonDownload = (items: BaseItemDto[]) =>
  render(
    <DownloadItems
      items={items}
      MissingDownloadIconComponent={() => <></>}
      DownloadedIconComponent={() => <></>}
    />,
  );

/** Presses Download in the sheet and lets the wait for its dismissal pass. */
const confirmDownload = async (
  label:
    | string
    | RegExp = /^item_card\.download\.download_(button|movie|episodes?)$/,
) => {
  // The title over the sheet can read the same: the button is the last.
  await fireEvent.press(screen.getAllByText(label).at(-1)!);
  await act(async () => {
    await jest.runOnlyPendingTimersAsync();
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  // Clearing keeps a stubbed answer, and it must not outlive its test.
  // Resetting every mock instead would also wipe the ones jest-expo sets up.
  jest.mocked(getDownloadStreamUrl).mockReset();
  jest.mocked(getDownloadDecision).mockReset();
  jest.mocked(getDownloadDecision).mockResolvedValue({ kind: "direct" });
  mockDownloadedItems = [];
  mockSettings = null;
  mockProcesses = [];
  getDefaultStore().set(queueAtom, []);
  mockIconMounts = {};
  mockIconsShown = {};
  mockSheetPropsByMount = [];
});

afterEach(() => {
  jest.useRealTimers();
});

describe("DownloadSingleItem", () => {
  test.each([
    ["downloads", false],
    ["downloaded", true],
  ])(
    "keeps the %s icon mounted when another episode finishes",
    async (name, isDownloaded) => {
      const item = episode(1);
      mockDownloadedItems = isDownloaded ? [{ item }] : [];
      const view = await render(<DownloadSingleItem item={item} />);
      const mountsBeforeDownload = mockIconMounts[name] ?? 0;
      expect(mockIconsShown[name]).toBe(1);

      mockDownloadedItems = [...mockDownloadedItems, { item: episode(2) }];
      await view.rerender(<DownloadSingleItem item={item} />);

      expect(mockIconsShown[name]).toBe(1);
      expect(mockIconMounts[name]).toBe(mountsBeforeDownload);
    },
  );

  // Sentry REACT-NATIVE-FX: the item page shows the download button for an
  // item the server lists no media source for. Confirming the sheet threw "No
  // api or user or item" where nobody caught it, so the user saw nothing
  // happen and the app reported an error of its own.
  test("tells the user when the item has no media source to download", async () => {
    await render(<DownloadSingleItem item={FOLDER} />);

    await confirmDownload();

    expect(toast.error).toHaveBeenCalledWith(
      "home.downloads.toasts.no_media_source_to_download",
    );
    expect(getDownloadStreamUrl).not.toHaveBeenCalled();
    expect(mockStartBackgroundDownload).not.toHaveBeenCalled();
  });

  // The throw was the only trace of this state. What kind of item it was
  // stays in the local log, which is where a user's own situation belongs.
  test("keeps a turned-down download in the local log without reporting it", async () => {
    await render(<DownloadSingleItem item={FOLDER} />);

    await confirmDownload();

    expect(writeToLog).toHaveBeenCalledWith("WARN", expect.any(String), {
      itemType: "Folder",
    });
    expect(logAndCaptureError).not.toHaveBeenCalled();
  });

  test("starts the download of an item that has a media source", async () => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: MEDIA_SOURCE,
    });
    await render(<DownloadSingleItem item={MOVIE} />);

    await confirmDownload();

    expect(toast.error).not.toHaveBeenCalled();
    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ mediaSourceId: "source-1" }),
    );
    expect(mockStartBackgroundDownload).toHaveBeenCalledTimes(1);
  });

  // The sheet asked for the bitrates lowest first, to be read bottom up in an
  // iOS menu that reversed them. Menus keep their order now, so Max came last.
  test("lists the qualities from the original down", async () => {
    await render(<DownloadSingleItem item={MOVIE} />);

    const bitrates = screen
      .getAllByText(/^(item_card\.download\.original_quality|[\d.]+ [Mk]bps)$/)
      .map((option) => option.props.children);
    expect(bitrates).toEqual([
      "item_card.download.original_quality",
      "120 Mbps",
      "80 Mbps",
      "60 Mbps",
      "40 Mbps",
      "20 Mbps",
      "15 Mbps",
      "10 Mbps",
      "8 Mbps",
      "6 Mbps",
      "4 Mbps",
      "3 Mbps",
      "1.5 Mbps",
      "720 kbps",
      "420 kbps",
    ]);
  });

  test("draws the ring of a download in progress filled to its progress", async () => {
    mockProcesses = [{ item: MOVIE, progress: 40 }];
    await render(<DownloadSingleItem item={MOVIE} />);

    const [track, ring] = hostViews("RNSVGCircle");
    const circumference = 2 * Math.PI * Number(ring.props.r);
    expect(ring.props.strokeDashoffset).toBeCloseTo(circumference * 0.6);
    expect(track.props.strokeDashoffset).toBeUndefined();
    // Turned a quarter back, so the ring starts filling from the top.
    expect(hostViews("RNSVGSvgView")[0].props.transform).toEqual([
      { rotate: "-90deg" },
    ]);
  });
});

// The page of an episode stays when another one is picked in its season row.
test("a quality picked for one episode is not kept for the next", async () => {
  jest.mocked(getDownloadStreamUrl).mockResolvedValue({
    url: "http://server/download",
    sessionId: null,
    mediaSource: MEDIA_SOURCE,
  });
  const quality = () => mockStartBackgroundDownload.mock.lastCall?.[3].key;
  const { rerender } = await render(<DownloadSingleItem item={episode(1)} />);
  await openSheet();
  await fireEvent.press(screen.getByText("1.5 Mbps"));
  await confirmDownload();
  expect(quality()).toBe("1.5 Mbps");

  await rerender(<DownloadSingleItem item={episode(2)} />);
  await openSheet();
  await confirmDownload();
  expect(quality()).toBe("Max");
});

describe("DownloadSingleItem, picking a version", () => {
  // Stream indexes are numbered per version, so B's tracks are not A's.
  const versions: BaseItemDto = {
    ...MOVIE,
    MediaSources: [
      {
        Id: "source-a",
        Name: "Version A",
        DefaultAudioStreamIndex: 1,
        DefaultSubtitleStreamIndex: 2,
        MediaStreams: [],
      },
      {
        Id: "source-b",
        Name: "Version B",
        DefaultAudioStreamIndex: 3,
        DefaultSubtitleStreamIndex: 4,
        MediaStreams: [],
      },
    ],
  };

  beforeEach(() => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: versions.MediaSources?.[1],
    });
  });

  // Switching the version kept the tracks of the first one, so the download
  // asked for, and the offline player then restored, indexes from version A.
  test("downloads the tracks of the version picked, not of the first one", async () => {
    await render(<DownloadSingleItem item={versions} />);

    await fireEvent.press(screen.getByText("Version B"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "source-b",
        audioStreamIndex: 3,
        subtitleStreamIndex: 4,
      }),
    );
    expect(mockStartBackgroundDownload).toHaveBeenCalledWith(
      "http://server/download",
      expect.objectContaining({ Id: "movie-1" }),
      expect.anything(),
      expect.anything(),
      3,
      4,
      undefined,
    );
  });

  test("keeps the language picked on the first version", async () => {
    mockSettings = { rememberAudioSelections: true };
    const audio = (index: number, language: string, title: string) => ({
      Type: "Audio" as const,
      Index: index,
      Language: language,
      DisplayTitle: title,
    });
    // As the server numbers them, Index is the position in the list. B has a
    // subtitle first, so its French track is 3 where A's is 2, and A's 2 is
    // B's English.
    await render(
      <DownloadSingleItem
        item={{
          ...MOVIE,
          MediaSources: [
            {
              Id: "source-a",
              Name: "Version A",
              DefaultAudioStreamIndex: 1,
              MediaStreams: [
                { Type: "Video", Index: 0 },
                audio(1, "eng", "English A"),
                audio(2, "fre", "French A"),
              ],
            },
            {
              Id: "source-b",
              Name: "Version B",
              DefaultAudioStreamIndex: 2,
              MediaStreams: [
                { Type: "Video", Index: 0 },
                { Type: "Subtitle", Index: 1 },
                audio(2, "eng", "English B"),
                audio(3, "fre", "French B"),
              ],
            },
          ],
        }}
      />,
    );

    await fireEvent.press(screen.getByText("French A"));
    await fireEvent.press(screen.getByText("Version B"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "source-b",
        audioStreamIndex: 3,
      }),
    );
  });

  // A's default "off" was carried over as if the user had turned subtitles
  // off, so B's own default subtitle was dropped.
  test("keeps the default subtitle of the version picked when none was picked", async () => {
    mockSettings = { rememberSubtitleSelections: true };
    const subtitle = (index: number) => ({
      Type: "Subtitle" as const,
      Index: index,
      Language: "eng",
      DisplayTitle: `English ${index}`,
    });
    await render(
      <DownloadSingleItem
        item={{
          ...MOVIE,
          MediaSources: [
            {
              Id: "source-a",
              Name: "Version A",
              DefaultSubtitleStreamIndex: -1,
              MediaStreams: [{ Type: "Video", Index: 0 }, subtitle(1)],
            },
            {
              Id: "source-b",
              Name: "Version B",
              DefaultSubtitleStreamIndex: 4,
              MediaStreams: [{ Type: "Video", Index: 0 }, subtitle(4)],
            },
          ],
        }}
      />,
    );

    await fireEvent.press(screen.getByText("Version B"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "source-b",
        subtitleStreamIndex: 4,
      }),
    );
  });

  describe("with a subtitle picked on the first version", () => {
    const subtitle = (index: number, language: string, title: string) => ({
      Type: "Subtitle" as const,
      Index: index,
      Language: language,
      DisplayTitle: title,
    });
    // B numbers its subtitles from 3 and defaults to English.
    const subtitledVersions: BaseItemDto = {
      ...MOVIE,
      MediaSources: [
        {
          Id: "source-a",
          Name: "Version A",
          DefaultSubtitleStreamIndex: 1,
          MediaStreams: [
            { Type: "Video", Index: 0 },
            subtitle(1, "eng", "English A"),
            subtitle(2, "fre", "French A"),
          ],
        },
        {
          Id: "source-b",
          Name: "Version B",
          DefaultSubtitleStreamIndex: 3,
          MediaStreams: [
            { Type: "Video", Index: 0 },
            subtitle(3, "eng", "English B"),
            subtitle(4, "fre", "French B"),
          ],
        },
      ],
    };

    beforeEach(() => {
      mockSettings = { rememberSubtitleSelections: true };
    });

    test("keeps that subtitle's language", async () => {
      await render(<DownloadSingleItem item={subtitledVersions} />);

      await fireEvent.press(screen.getByText("French A"));
      await fireEvent.press(screen.getByText("Version B"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-b",
          subtitleStreamIndex: 4,
        }),
      );
    });

    test("keeps subtitles off when they were turned off", async () => {
      await render(<DownloadSingleItem item={subtitledVersions} />);

      await fireEvent.press(screen.getByText("item_card.none"));
      await fireEvent.press(screen.getByText("Version B"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-b",
          subtitleStreamIndex: -1,
        }),
      );
    });

    // The remember settings carry a track to the next item. Another version
    // of the same one is not that, so the pick follows it either way.
    test("keeps the pick when remembering subtitles is off", async () => {
      mockSettings = {};
      await render(<DownloadSingleItem item={subtitledVersions} />);

      await fireEvent.press(screen.getByText("item_card.none"));
      await fireEvent.press(screen.getByText("Version B"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-b",
          subtitleStreamIndex: -1,
        }),
      );
    });

    // The version menu calls back for the row already selected too.
    test("keeps the pick when the same version is picked again", async () => {
      mockSettings = {};
      await render(<DownloadSingleItem item={subtitledVersions} />);

      await fireEvent.press(screen.getByText("French A"));
      await fireEvent.press(screen.getByText("Version A"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-a",
          subtitleStreamIndex: 2,
        }),
      );
    });

    // B has no French and falls back to its own default; that default is not
    // the user's pick, which is still French back on A.
    test("keeps the pick through a version that does not have it", async () => {
      await render(
        <DownloadSingleItem
          item={{
            ...subtitledVersions,
            MediaSources: [
              subtitledVersions.MediaSources?.[0] ?? {},
              {
                Id: "source-b",
                Name: "Version B",
                DefaultSubtitleStreamIndex: -1,
                MediaStreams: [
                  { Type: "Video", Index: 0 },
                  subtitle(3, "eng", "English B"),
                ],
              },
            ],
          }}
        />,
      );

      await fireEvent.press(screen.getByText("French A"));
      await fireEvent.press(screen.getByText("Version B"));
      await fireEvent.press(screen.getByText("Version A"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-a",
          subtitleStreamIndex: 2,
        }),
      );
    });
  });

  describe("with an audio track picked on the first version", () => {
    const audio = (
      index: number,
      language: string,
      title: string,
      codec = "aac",
    ) => ({
      Type: "Audio" as const,
      Index: index,
      Language: language,
      DisplayTitle: title,
      Codec: codec,
    });
    const versionA = {
      Id: "source-a",
      Name: "Version A",
      DefaultAudioStreamIndex: 1,
      MediaStreams: [
        { Type: "Video" as const, Index: 0 },
        audio(1, "eng", "English A"),
        audio(2, "fre", "French A"),
      ],
    };
    const withVersionB = (
      streams: ReturnType<typeof audio>[],
      defaultIndex: number,
    ): BaseItemDto => ({
      ...MOVIE,
      MediaSources: [
        versionA,
        {
          Id: "source-b",
          Name: "Version B",
          DefaultAudioStreamIndex: defaultIndex,
          MediaStreams: [{ Type: "Video", Index: 0 }, ...streams],
        },
      ],
    });

    test("keeps the pick when remembering audio is off", async () => {
      mockSettings = {};
      await render(
        <DownloadSingleItem
          item={withVersionB(
            [audio(1, "eng", "English B"), audio(2, "fre", "French B")],
            1,
          )}
        />,
      );

      await fireEvent.press(screen.getByText("French A"));
      await fireEvent.press(screen.getByText("Version B"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-b",
          audioStreamIndex: 2,
        }),
      );
    });

    test("keeps the pick through a version that does not have it", async () => {
      mockSettings = { rememberAudioSelections: true };
      await render(
        <DownloadSingleItem
          item={withVersionB(
            [audio(1, "eng", "English B"), audio(2, "ger", "German B")],
            1,
          )}
        />,
      );

      await fireEvent.press(screen.getByText("French A"));
      await fireEvent.press(screen.getByText("Version B"));
      await fireEvent.press(screen.getByText("Version A"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-a",
          audioStreamIndex: 2,
        }),
      );
    });

    // A remux of the same film: other codec, other title, French first.
    test("keeps the pick's language on a version encoded differently", async () => {
      mockSettings = { rememberAudioSelections: true };
      await render(
        <DownloadSingleItem
          item={withVersionB(
            [
              audio(1, "fre", "French B", "truehd"),
              audio(2, "eng", "English B", "truehd"),
            ],
            2,
          )}
        />,
      );

      await fireEvent.press(screen.getByText("French A"));
      await fireEvent.press(screen.getByText("Version B"));
      await confirmDownload();

      expect(getDownloadStreamUrl).toHaveBeenCalledWith(
        expect.objectContaining({
          mediaSourceId: "source-b",
          audioStreamIndex: 1,
        }),
      );
    });
  });
});

describe("DownloadSingleItem, picks made on two versions", () => {
  const track = (
    type: "Audio" | "Subtitle",
    index: number,
    language: string,
    title: string,
  ) => ({
    Type: type,
    Index: index,
    Language: language,
    DisplayTitle: title,
    Codec: type === "Audio" ? "aac" : "subrip",
  });
  // B has a third audio track, so its subtitles are numbered one higher.
  const twoVersions: BaseItemDto = {
    ...MOVIE,
    MediaSources: [
      {
        Id: "source-a",
        Name: "Version A",
        DefaultAudioStreamIndex: 1,
        DefaultSubtitleStreamIndex: -1,
        MediaStreams: [
          { Type: "Video", Index: 0 },
          track("Audio", 1, "eng", "English audio A"),
          track("Audio", 2, "fre", "French audio A"),
          track("Subtitle", 3, "eng", "English subtitles A"),
          track("Subtitle", 4, "fre", "French subtitles A"),
        ],
      },
      {
        Id: "source-b",
        Name: "Version B",
        DefaultAudioStreamIndex: 1,
        DefaultSubtitleStreamIndex: -1,
        MediaStreams: [
          { Type: "Video", Index: 0 },
          track("Audio", 1, "eng", "English audio B"),
          track("Audio", 2, "fre", "French audio B"),
          track("Audio", 3, "ger", "German audio B"),
          track("Subtitle", 4, "eng", "English subtitles B"),
          track("Subtitle", 5, "fre", "French subtitles B"),
        ],
      },
    ],
  };

  beforeEach(() => {
    mockSettings = {};
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: twoVersions.MediaSources?.[0],
    });
  });

  // With remembering off, a series' remembered subtitle stays out of it: no
  // track was picked, so the version keeps its own default.
  test("leaves the series memory out when remembering is off", async () => {
    clearMmkv();
    rememberSeriesTrack("series-1", { subtitleLang: "fre" });
    const episode: BaseItemDto = {
      ...twoVersions,
      Type: "Episode",
      SeriesId: "series-1",
    };
    await render(<DownloadSingleItem item={episode} />);

    await fireEvent.press(screen.getByText("Version B"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "source-b",
        subtitleStreamIndex: -1,
      }),
    );
    clearMmkv();
  });

  // Smart turns subtitles on for audio in another language than the one the
  // subtitles are wanted in. French audio picked on A, German subtitles picked
  // on B: C has no German, and Smart must read the French it carried.
  test("applies the subtitle mode to the audio picked on another version", async () => {
    mockSettings = {
      subtitleMode: "Smart" as never,
      defaultSubtitleLanguage: { ThreeLetterISOLanguageName: "eng" } as never,
    };
    const third: BaseItemDto = {
      ...twoVersions,
      MediaSources: [
        ...(twoVersions.MediaSources ?? []),
        {
          Id: "source-c",
          Name: "Version C",
          DefaultAudioStreamIndex: 1,
          DefaultSubtitleStreamIndex: -1,
          MediaStreams: [
            { Type: "Video", Index: 0 },
            track("Audio", 1, "eng", "English audio C"),
            track("Audio", 2, "fre", "French audio C"),
            track("Subtitle", 3, "eng", "English subtitles C"),
          ],
        },
      ],
    };
    third.MediaSources?.[1]?.MediaStreams?.push(
      track("Subtitle", 6, "ger", "German subtitles B"),
    );
    await render(<DownloadSingleItem item={third} />);

    await fireEvent.press(screen.getByText("French audio A"));
    await fireEvent.press(screen.getByText("Version B"));
    await fireEvent.press(screen.getByText("German subtitles B"));
    await fireEvent.press(screen.getByText("Version C"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "source-c",
        audioStreamIndex: 2,
        subtitleStreamIndex: 3,
      }),
    );
  });

  // Each pick is matched from the version it was made on: B's subtitle 5 read
  // on A, where no stream has that Index, would lose it.
  test("matches each pick from its own version", async () => {
    await render(<DownloadSingleItem item={twoVersions} />);

    await fireEvent.press(screen.getByText("French audio A"));
    await fireEvent.press(screen.getByText("Version B"));
    await fireEvent.press(screen.getByText("French subtitles B"));
    await fireEvent.press(screen.getByText("Version A"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaSourceId: "source-a",
        audioStreamIndex: 2,
        subtitleStreamIndex: 4,
      }),
    );
  });
});

describe("the quality of a download", () => {
  beforeEach(() => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: MEDIA_SOURCE,
    });
  });

  // A file has no connection to adapt to: Auto downloads as Max does.
  test("is Max, with no cap, when the default quality is Auto", async () => {
    mockSettings = { defaultBitrate: { key: "Auto", value: undefined } };
    await render(<DownloadSingleItem item={MOVIE} />);

    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ maxStreamingBitrate: undefined }),
    );
    expect(mockStartBackgroundDownload).toHaveBeenCalledWith(
      "http://server/download",
      expect.objectContaining({ Id: "movie-1" }),
      MEDIA_SOURCE,
      { key: "Max", value: undefined },
      undefined,
      -1,
      undefined,
    );
  });

  test("is not offered as Auto", async () => {
    mockSettings = { defaultBitrate: { key: "Auto", value: undefined } };
    await render(<DownloadSingleItem item={MOVIE} />);

    // The sheet lists its qualities as it renders, as the test above reads them: Auto is none of them.
    const qualities = screen
      .getAllByText(
        /^(Auto|item_card\.quality_auto|item_card\.download\.original_quality|[\d.]+ [Mk]bps)$/,
      )
      .map((option) => option.props.children);
    expect(qualities).toContain("item_card.download.original_quality");
    expect(qualities).not.toContain("Auto");
    expect(qualities).not.toContain("item_card.quality_auto");
  });

  test("starts from a cap of its own when the default is none of them", async () => {
    mockSettings = { defaultBitrate: { key: "2 Mb/s", value: 2_000_000 } };
    await render(<DownloadSingleItem item={MOVIE} />);

    expect(settingOf("item_card.quality")).toBe("1.5 Mbps");
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ maxStreamingBitrate: 1_500_000 }),
    );
  });

  test("keeps a fixed default quality", async () => {
    mockSettings = { defaultBitrate: { key: "4 Mb/s", value: 4_000_000 } };
    await render(<DownloadSingleItem item={MOVIE} />);

    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ maxStreamingBitrate: 4_000_000 }),
    );
  });
});

// Only playback forces the original file: a download at Max is asked for as before.
test("never transcoding at Max changes nothing to a download", async () => {
  const asked = async (neverTranscodeAtMax: boolean) => {
    jest.mocked(getDownloadStreamUrl).mockClear();
    mockSettings = {
      defaultBitrate: { key: "Max", value: undefined },
      neverTranscodeAtMax,
    };
    await render(<DownloadSingleItem item={MOVIE} />);
    await confirmDownload();
    await screen.unmount();
    return jest.mocked(getDownloadStreamUrl).mock.calls;
  };
  jest.mocked(getDownloadStreamUrl).mockResolvedValue({
    url: "http://server/download",
    sessionId: null,
    mediaSource: MEDIA_SOURCE,
  });

  const before = await asked(false);
  expect(before).toHaveLength(1);
  expect(await asked(true)).toEqual(before);
});

describe("DownloadItems, sending one episode of a season", () => {
  beforeEach(() => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: { Id: "source", MediaStreams: [] },
    });
  });

  // The sheet took its source and tracks from the first episode of the list
  // while the one left to download was another, so the server was asked for
  // that episode with a media source id that belongs to a different one.
  test("downloads the last one pending with its own media source and default tracks", async () => {
    mockDownloadedItems = [{ item: episode(1) }];
    await renderSeasonDownload([episode(1), episode(2)]);

    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledTimes(1);
    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({ Id: "episode-2" }),
        mediaSourceId: "source-2",
        audioStreamIndex: 2,
        subtitleStreamIndex: 12,
      }),
    );
    expect(mockStartBackgroundDownload).toHaveBeenCalledWith(
      "http://server/download",
      expect.objectContaining({ Id: "episode-2" }),
      expect.anything(),
      expect.anything(),
      2,
      12,
      undefined,
    );
  });

  // The first episode can be downloaded and no longer have a source on the
  // server (its file was removed there). That is not the episode being asked
  // for, so it must not turn the download down.
  test("does not turn the last one pending down because the first episode has no media source", async () => {
    const downloaded = { ...episode(1), MediaSources: [] };
    mockDownloadedItems = [{ item: downloaded }];
    await renderSeasonDownload([downloaded, episode(2)]);

    await confirmDownload();

    expect(toast.error).not.toHaveBeenCalled();
    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ mediaSourceId: "source-2" }),
    );
    expect(mockStartBackgroundDownload).toHaveBeenCalledTimes(1);
  });

  // The sheet lists the versions to pick from as well, and picking one of the
  // first episode's sent a source the pending episode does not have.
  test("offers the versions of the last one pending and downloads the one picked", async () => {
    const pending: BaseItemDto = {
      ...episode(2),
      MediaSources: [
        ...(episode(2).MediaSources ?? []),
        { Id: "source-2b", Name: "Episode 2, version B", MediaStreams: [] },
      ],
    };
    const downloaded: BaseItemDto = {
      ...episode(1),
      MediaSources: [
        { Id: "source-1", Name: "Episode 1, version A", MediaStreams: [] },
      ],
    };
    mockDownloadedItems = [{ item: downloaded }];
    await renderSeasonDownload([downloaded, pending]);

    expect(screen.queryByText("Episode 1, version A")).toBeNull();
    await fireEvent.press(screen.getByText("Episode 2, version B"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({ Id: "episode-2" }),
        mediaSourceId: "source-2b",
      }),
    );
  });

  // The hook has told the user and reported it by then. Its throw went out of the loop, so the
  // episodes after that one never started, and out of the timer nobody catches.
  test("starts the episodes after one that could not start", async () => {
    mockStartBackgroundDownload.mockRejectedValueOnce(new Error("disk full"));
    await renderSeasonDownload([episode(1), episode(2)]);

    await confirmDownload();

    expect(
      mockStartBackgroundDownload.mock.calls.map(([, item]) => item.Id),
    ).toEqual(["episode-1", "episode-2"]);
  });

  // A screen reader found a switch with no name.
  test("names the unwatched only switch", async () => {
    await renderSeasonDownload([episode(1), episode(2)]);

    expect(
      screen.getByRole("switch", {
        name: "item_card.download.download_unwatched_only",
      }),
    ).toBeTruthy();
  });

  // Not a regression of the above, and green before it was fixed: "unwatched
  // only" narrows what is sent, not what is pending. The sheet offers no
  // source or tracks then, and each episode resolves its own. Pinned so a
  // later change to which item the sheet follows does not pull this case in.
  test("downloads the one left by the unwatched only switch with its own media source", async () => {
    const watched = { ...episode(1), UserData: { Key: "", Played: true } };
    await renderSeasonDownload([watched, episode(2)]);

    await fireEvent.press(screen.getByRole("switch"));
    await confirmDownload();

    expect(getDownloadStreamUrl).toHaveBeenCalledTimes(1);
    expect(getDownloadStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({
        item: expect.objectContaining({ Id: "episode-2" }),
        mediaSourceId: "source-2",
        audioStreamIndex: 2,
        subtitleStreamIndex: 12,
      }),
    );
  });
});

/**
 * A check the server never answers, settled by its abort as the real request
 * is. One that ignored it would hold a slot of the app-wide limiter for the
 * rest of the file, and a later spec's check would never start.
 */
const pendingUntilAborted = (signal?: AbortSignal) =>
  new Promise<never>((_resolve, reject) => {
    signal?.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });

// On a phone held sideways the sheet is capped at the screen's height, so a
// movie with subtitles or a season's opened list pushed Download below it, and
// nothing in the sheet scrolled to bring it back.
test.each([
  ["a movie", [MOVIE]],
  ["a season", [episode(1), episode(2)]],
])("lets the sheet of %s scroll down to Download", async (_name, items) => {
  await renderSeasonDownload(items);

  const [sheet] = hostViews("RCTScrollView");

  expect(sheet && textIn(sheet).at(-1)).toMatch(/^item_card\.download\./);
});

describe("direct or transcode", () => {
  // Download is refused for this account, so there is nothing to preview.
  test("asks nothing for an account that may not download", async () => {
    const store = getDefaultStore();
    const allowed = store.get(userAtom);
    store.set(userAtom, {
      Id: "user-1",
      Policy: { EnableContentDownloading: false },
    } as typeof allowed);
    try {
      await render(<DownloadSingleItem item={MOVIE} />);

      await openSheet();

      expect(getDownloadDecision).not.toHaveBeenCalled();
      expect(screen.queryByText(/item_card.download.decision/)).toBeNull();
    } finally {
      store.set(userAtom, allowed);
    }
  });

  test("shows the decision for a single item before downloading", async () => {
    jest.mocked(getDownloadDecision).mockResolvedValue({
      kind: "transcode",
      reasons: ["SubtitleCodecNotSupported"],
    });
    await render(<DownloadSingleItem item={MOVIE} />);

    await openSheet();

    expect(
      await screen.findByText("item_card.download.decision_transcode"),
    ).toBeTruthy();
    expect(getDownloadDecision).toHaveBeenCalledWith(
      expect.objectContaining({ mediaSourceId: "source-1" }),
      expect.anything(),
    );
  });

  test("asks nothing before the sheet opens", async () => {
    await render(<DownloadSingleItem item={MOVIE} />);

    await act(async () => {
      await jest.runOnlyPendingTimersAsync();
    });

    expect(getDownloadDecision).not.toHaveBeenCalled();
  });

  test("checks only the unwatched episodes when the sheet is set to", async () => {
    jest
      .mocked(getDownloadDecision)
      .mockResolvedValue({ kind: "transcode", reasons: [] });
    const watched = {
      ...episode(1),
      UserData: { Played: true },
    } as BaseItemDto;
    await renderSeasonDownload([watched, episode(2), episode(3)]);
    await openSheet();
    // The spec `t` drops the counts, so read the episodes the summary lists.
    await fireEvent.press(
      await screen.findByText("item_card.download.decisions_summary"),
    );
    const listed = () =>
      screen
        .getAllByText(/^Episode \d/)
        .map((row) => String(row.props.children).split("  ")[0]);
    expect(listed()).toEqual(["Episode 1", "Episode 2", "Episode 3"]);

    await fireEvent.press(screen.getByRole("switch"));

    expect(listed()).toEqual(["Episode 2", "Episode 3"]);
    // Episodes 2 and 3 were answered already; the toggle only shrinks the set.
    expect(getDownloadDecision).toHaveBeenCalledTimes(3);
  });

  test("lets the user download while checks are still running", async () => {
    jest
      .mocked(getDownloadDecision)
      .mockImplementation((_request, signal) => pendingUntilAborted(signal));
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: MEDIA_SOURCE,
    });
    await render(<DownloadSingleItem item={MOVIE} />);
    await openSheet();
    expect(getDownloadDecision).toHaveBeenCalledTimes(1);
    const [, signal] = jest.mocked(getDownloadDecision).mock.calls[0];
    expect(signal?.aborted).toBe(false);

    await confirmDownload();

    expect(mockStartBackgroundDownload).toHaveBeenCalledTimes(1);
  });

  test("does not check an item with no media source", async () => {
    await render(<DownloadSingleItem item={FOLDER} />);

    await openSheet();
    await act(async () => {
      await jest.runOnlyPendingTimersAsync();
    });

    expect(getDownloadDecision).not.toHaveBeenCalled();
  });

  test("stops checking when the sheet closes", async () => {
    let signal: AbortSignal | undefined;
    jest
      .mocked(getDownloadDecision)
      .mockImplementation((_request, querySignal) => {
        signal = querySignal;
        return pendingUntilAborted(querySignal);
      });
    await render(<DownloadSingleItem item={MOVIE} />);
    await openSheet();
    await act(async () => {
      await jest.runOnlyPendingTimersAsync();
    });
    expect(signal?.aborted).toBe(false);

    await act(async () => {
      mockSheetProps.onDismiss?.();
    });

    expect(signal?.aborted).toBe(true);
  });

  describe("with two sheets open", () => {
    // Each check's signal, by the item it asks about.
    let signals: Record<string, (AbortSignal | undefined)[]>;

    beforeEach(() => {
      signals = {};
      jest
        .mocked(getDownloadDecision)
        .mockImplementation((request, querySignal) => {
          const id = request.item?.Id ?? "";
          signals[id] = [...(signals[id] ?? []), querySignal];
          return pendingUntilAborted(querySignal);
        });
    });

    /** Opens every sheet on screen and lets their checks start. */
    const openBothSheets = async () => {
      for (const button of screen.getAllByText("open-download-sheet")) {
        await fireEvent.press(button);
      }
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
    };

    // CodeRabbit on #2568: closing one sheet cancelled every check, the other
    // sheet's included, and its preview stayed on "checking" while open.
    test("closing one leaves the other's checks running", async () => {
      const other: BaseItemDto = { ...MOVIE, Id: "movie-2", Name: "Other" };
      await render(
        <>
          <DownloadSingleItem item={MOVIE} />
          <DownloadSingleItem item={other} />
        </>,
      );
      await openBothSheets();

      await act(async () => {
        mockSheetPropsByMount[0].onDismiss?.();
      });

      expect(signals["movie-1"].map((s) => s?.aborted)).toEqual([true]);
      expect(signals["movie-2"].map((s) => s?.aborted)).toEqual([false]);
    });

    test("closing one keeps a check the other still shows", async () => {
      await render(
        <>
          <DownloadSingleItem item={MOVIE} />
          <DownloadSingleItem item={MOVIE} />
        </>,
      );
      await openBothSheets();
      // Same item and choices: both sheets show the one request.
      expect(signals["movie-1"]).toHaveLength(1);

      await act(async () => {
        mockSheetPropsByMount[0].onDismiss?.();
      });

      expect(signals["movie-1"][0]?.aborted).toBe(false);
    });
  });
});

describe("DownloadItems, picking languages for a season", () => {
  /** English first and by default; German and Swedish where they are named. */
  const inLanguages = (
    number: number,
    audio: string[],
    subtitles: string[],
  ): BaseItemDto => ({
    ...episode(number),
    ParentIndexNumber: 1,
    IndexNumber: number,
    MediaSources: [
      {
        Id: `source-${number}`,
        DefaultAudioStreamIndex: 1,
        DefaultSubtitleStreamIndex: -1,
        MediaStreams: [
          ...audio.map((LocalizedLanguage, i) => ({
            Type: "Audio" as const,
            Index: i + 1,
            Language: LocalizedLanguage.slice(0, 3).toLowerCase(),
            LocalizedLanguage,
          })),
          ...subtitles.map((LocalizedLanguage, i) => ({
            Type: "Subtitle" as const,
            Index: i + 11,
            Language: LocalizedLanguage.slice(0, 3).toLowerCase(),
            LocalizedLanguage,
          })),
        ],
      },
    ],
  });
  const SEASON = [
    inLanguages(1, ["English", "German"], ["Swedish"]),
    inLanguages(2, ["English"], ["Swedish"]),
    inLanguages(3, ["English"], ["Danish"]),
  ];

  /** The tracks each episode was asked for with, in the order of the list. */
  const requested = () =>
    jest
      .mocked(getDownloadStreamUrl)
      .mock.calls.map(([{ audioStreamIndex, subtitleStreamIndex }]) => [
        audioStreamIndex,
        subtitleStreamIndex,
      ]);

  beforeEach(() => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: MEDIA_SOURCE,
    });
  });

  test("downloads each episode's own track in the language, or its default", async () => {
    await renderSeasonDownload(SEASON);
    await fireEvent.press(
      screen.getAllByText("item_card.download.language_in_some")[0],
    );
    await confirmDownload();

    expect(requested()).toEqual([
      [2, -1],
      [1, -1],
      [1, -1],
    ]);
    // What the download records is what it was asked for with.
    expect(
      mockStartBackgroundDownload.mock.calls.map((call) => call[4]),
    ).toEqual([2, 1, 1]);
    // And which episodes got the pick, for the player to go back to.
    expect(
      mockStartBackgroundDownload.mock.calls.map((call) => call[6]),
    ).toEqual([{ audio: true, at: expect.any(Number) }, undefined, undefined]);
  });

  test("leaves every episode its default when nothing is picked", async () => {
    await renderSeasonDownload(SEASON);
    expect(settingOf("item_card.audio")).toBe("English");
    await confirmDownload();
    expect(requested()).toEqual([
      [1, -1],
      [1, -1],
      [1, -1],
    ]);
  });

  test("says which episodes lack the language", async () => {
    await renderSeasonDownload(SEASON);
    await fireEvent.press(
      screen.getAllByText("item_card.download.language_in_some")[0],
    );
    expect(settingOf("item_card.audio")).toBe(
      "German, item_card.download.episodes_get",
    );
  });

  // The check answers for the download that will be made, tracks included.
  test("checks the download again with the language picked", async () => {
    await renderSeasonDownload(SEASON);
    await openSheet();
    jest.mocked(getDownloadDecision).mockClear();
    await fireEvent.press(
      screen.getAllByText("item_card.download.language_in_some")[0],
    );
    expect(
      jest
        .mocked(getDownloadDecision)
        .mock.calls.map(([{ item, audioStreamIndex }]) => [
          item?.Id,
          audioStreamIndex,
        ]),
    ).toEqual([["episode-1", 2]]);
  });

  describe("of a series that offers more than one season", () => {
    const LATER = {
      ...inLanguages(4, ["English", "Danish"], []),
      ParentIndexNumber: 2,
    };
    const ALL = [...SEASON, LATER];
    const sheet = (target: BaseItemDto) => (
      <DownloadItems
        items={ALL}
        choices={[
          { kind: "episode", items: [target] },
          { kind: "season", items: SEASON },
          { kind: "series", items: ALL },
        ]}
        MissingDownloadIconComponent={() => <></>}
        DownloadedIconComponent={() => <></>}
      />
    );
    const pick = (kind: DownloadChoice["kind"]) =>
      fireEvent.press(screen.getByTestId(`download-choice-${kind}`));
    const pickedAudio = () =>
      mockStartBackgroundDownload.mock.calls.map((call) => call[4]);

    test("keeps the language from the season to the whole series", async () => {
      await render(sheet(SEASON[0]));
      await openSheet();
      await pick("season");
      await fireEvent.press(
        screen.getAllByText("item_card.download.language_in_some")[0],
      );
      await pick("series");
      await confirmDownload("item_card.download.download_episodes");
      expect(pickedAudio()).toEqual([2, 1, 1, 1]);
    });

    // It read "dan" once the season was picked, which has no Danish to name it.
    test("still names a language that only another season has", async () => {
      await render(sheet(SEASON[0]));
      await openSheet();
      await pick("series");
      // Danish audio comes before English and German, by name.
      await fireEvent.press(
        screen.getAllByText("item_card.download.language_in_some")[0],
      );
      await pick("season");
      expect(settingOf("item_card.audio")).toMatch(/^Danish, /);
    });

    // CodeRabbit on #2958: the one episode left came down in its default.
    test("keeps the language for a season with one episode left", async () => {
      const versions: BaseItemDto = {
        ...SEASON[0],
        MediaSources: [
          ...(SEASON[0].MediaSources ?? []),
          {
            Id: "other-version",
            Name: "Other",
            DefaultAudioStreamIndex: 5,
            MediaStreams: [
              {
                Type: "Audio",
                Index: 5,
                Language: "eng",
                DisplayTitle: "By hand",
              },
              { Type: "Audio", Index: 6, Language: "ger" },
            ],
          },
        ],
      };
      const season = [versions, SEASON[1], SEASON[2]];
      mockSettings = {} as Settings;
      mockDownloadedItems = [{ item: SEASON[1] }, { item: SEASON[2] }];
      await render(
        <DownloadItems
          items={[...season, LATER]}
          choices={[
            { kind: "season", items: season },
            { kind: "series", items: [...season, LATER] },
          ]}
          MissingDownloadIconComponent={() => <></>}
          DownloadedIconComponent={() => <></>}
        />,
      );
      await openSheet();
      await pick("series");
      // Danish comes before German.
      await fireEvent.press(
        screen.getAllByText("item_card.download.language_in_some")[1],
      );
      await pick("season");
      await confirmDownload("item_card.download.download_episodes");
      expect(pickedAudio()).toEqual([2]);

      await openSheet();
      await fireEvent.press(screen.getByText("Other"));
      await confirmDownload("item_card.download.download_episodes");
      expect(pickedAudio()).toEqual([2, 6]);
      // Next goes back to it after an episode that lacks the language.
      const recorded = () => mockStartBackgroundDownload.mock.lastCall?.[6];
      expect(recorded()).toMatchObject({ audio: true, subtitle: false });

      // A track chosen by hand since is that episode's own.
      await openSheet();
      await fireEvent.press(screen.getByText(/By hand/));
      await confirmDownload("item_card.download.download_episodes");
      expect(pickedAudio()).toEqual([2, 6, 5]);
      expect(recorded()).toBeUndefined();
    });

    // Play moved on to the next episode, as for the quality.
    test("starts from the defaults again for the next episode", async () => {
      const { rerender } = await render(sheet(SEASON[0]));
      await openSheet();
      await pick("season");
      await fireEvent.press(
        screen.getAllByText("item_card.download.language_in_some")[0],
      );
      await rerender(sheet(SEASON[1]));
      await confirmDownload("item_card.download.download_episodes");
      expect(pickedAudio()).toEqual([1, 1, 1]);
    });
  });

  test("keeps the track pickers when one episode is left to download", async () => {
    mockDownloadedItems = [{ item: SEASON[1] }, { item: SEASON[2] }];
    await renderSeasonDownload(SEASON);
    expect(screen.queryByText("English")).toBeNull();
    expect(screen.getByText("Track 2")).toBeOnTheScreen();
  });
});

// The page shows before its files are known, and Download said there were none.
describe("DownloadPageItem, before the full item is there", () => {
  const button = () => screen.getByText("open-download-sheet");

  test("waits for it", async () => {
    const { rerender } = await render(
      <DownloadPageItem item={MOVIE} isPending />,
    );
    expect(button().props.disabled).toBe(true);
    await rerender(<DownloadPageItem item={MOVIE} />);
    expect(button().props.disabled).toBeFalsy();
  });

  test("still leads to the downloads for one on the device", async () => {
    mockDownloadedItems = [{ item: MOVIE }];
    await render(<DownloadPageItem item={MOVIE} isPending />);
    expect(button().props.disabled).toBe(false);
  });
});

describe("DownloadItems, picking how much of a series", () => {
  const SEASON = [episode(1), episode(2), episode(3)];
  const CHOICES: DownloadChoice[] = [
    { kind: "episode", items: [SEASON[1]] },
    { kind: "season", items: SEASON },
  ];
  const sent = () =>
    mockStartBackgroundDownload.mock.calls.map(([, item]) => item.Id);
  const renderChoices = async (choices = CHOICES, items = SEASON) => {
    await render(
      <DownloadItems
        items={items}
        choices={choices}
        MissingDownloadIconComponent={() => <Text>not all here</Text>}
        DownloadedIconComponent={() => <Text>all here</Text>}
      />,
    );
    await openSheet();
  };
  const detailOf = (kind: DownloadChoice["kind"]) =>
    screen.getByTestId(`download-choice-${kind}`).props.accessibilityLabel;
  const isPicked = (kind: DownloadChoice["kind"]) =>
    screen.getByTestId(`download-choice-${kind}`).props.accessibilityState
      .selected;

  beforeEach(() => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: { Id: "source", MediaStreams: [] },
    });
  });

  test("opens on the season, and downloads the episode alone once picked", async () => {
    await renderChoices();
    expect(isPicked("season")).toBe(true);
    await fireEvent.press(screen.getByTestId("download-choice-episode"));
    await confirmDownload("item_card.download.download_episode");
    expect(sent()).toEqual(["episode-2"]);
  });

  test("downloads the season", async () => {
    await renderChoices();
    await confirmDownload("item_card.download.download_episodes");
    expect(sent()).toEqual(["episode-1", "episode-2", "episode-3"]);
  });

  test("opens on the season again after the episode was looked at", async () => {
    await renderChoices();
    await fireEvent.press(screen.getByTestId("download-choice-episode"));
    expect(isPicked("episode")).toBe(true);
    await act(async () => mockSheetProps.onDismiss?.());
    await openSheet();
    expect(isPicked("season")).toBe(true);
  });

  // Play moved on to the next episode, in a season that stayed the same.
  test("a quality picked for one episode is not kept for the next", async () => {
    const sheet = (target: BaseItemDto) => (
      <DownloadItems
        items={SEASON}
        choices={[
          { kind: "episode", items: [target] },
          { kind: "season", items: SEASON },
        ]}
        MissingDownloadIconComponent={() => <Text>not all here</Text>}
        DownloadedIconComponent={() => <Text>all here</Text>}
      />
    );
    const quality = () => mockStartBackgroundDownload.mock.lastCall?.[3].key;
    const { rerender } = await render(sheet(SEASON[0]));
    await openSheet();
    await fireEvent.press(screen.getByText("1.5 Mbps"));
    await fireEvent.press(screen.getByTestId("download-choice-season"));
    await fireEvent.press(screen.getByTestId("download-choice-episode"));
    await confirmDownload("item_card.download.download_episode");
    expect(quality()).toBe("1.5 Mbps");

    await rerender(sheet(SEASON[1]));
    await openSheet();
    await confirmDownload("item_card.download.download_episode");
    expect(quality()).toBe("Max");
  });

  test("shows how far the one episode picked has come down", async () => {
    mockProcesses = [{ item: SEASON[1], progress: 40 }];
    await renderChoices();
    const ring = hostViews("RNSVGCircle")[1];
    const circumference = 2 * Math.PI * Number(ring?.props.r);
    expect(ring?.props.strokeDashoffset).toBeCloseTo(circumference * 0.6);
  });

  // The button led to the downloads instead, so the rest had to wait.
  test("lets the season be picked while one episode comes down", async () => {
    mockProcesses = [{ item: SEASON[1], progress: 40 }];
    await renderChoices();
    expect(mockPush).not.toHaveBeenCalled();
  });

  // It opened on that episode, and Download only answered that it was coming.
  test.each(["coming down", "queued"])(
    "an episode %s is not offered again, the rest of its season is",
    async (state) => {
      if (state === "queued") {
        getDefaultStore().set(queueAtom, [
          { id: "job", item: SEASON[1], execute: async () => {} },
        ]);
      } else mockProcesses = [{ item: SEASON[1], progress: 40 }];
      await renderChoices();
      expect(
        screen.getByTestId("download-choice-episode").props.accessibilityState,
      ).toEqual({ selected: false, disabled: true });
      expect(detailOf("episode")).toContain(
        "home.downloads.live_activity.downloading",
      );
      expect(isPicked("season")).toBe(true);
      await confirmDownload("item_card.download.download_episodes");
      expect(sent()).toEqual(["episode-1", "episode-3"]);
    },
  );

  test("leads to the downloads once every episode is on its way or here", async () => {
    mockDownloadedItems = [{ item: SEASON[0] }];
    mockProcesses = [
      { item: SEASON[1], progress: 40 },
      { item: SEASON[2], progress: 0 },
    ];
    await renderChoices();
    expect(mockPush).toHaveBeenCalledWith("/downloads");
  });

  test("an episode on the device cannot be picked, the season is", async () => {
    mockDownloadedItems = [{ item: SEASON[1] }];
    await renderChoices();
    expect(
      screen.getByTestId("download-choice-episode").props.accessibilityState,
    ).toEqual({ selected: false, disabled: true });
    expect(isPicked("season")).toBe(true);
  });

  test("an episode with no file does not keep the series from being all here", async () => {
    mockDownloadedItems = SEASON.map((item) => ({ item }));
    const missing: BaseItemDto = { ...episode(4), LocationType: "Virtual" };
    await renderChoices(CHOICES, [...SEASON, missing]);
    expect(screen.getByText("all here")).toBeTruthy();
    expect(screen.queryByText("not all here")).toBeNull();
  });

  // With one episode left the switch counted for nothing, and was gone: the
  // watched one came down although it was still on.
  test("unwatched only still counts for a season with one watched episode left", async () => {
    const watched = { ...SEASON[0], UserData: { Key: "", Played: true } };
    const season = [watched, SEASON[1]];
    const choices: DownloadChoice[] = [
      { kind: "episode", items: [SEASON[1]] },
      { kind: "season", items: season },
    ];
    const sheet = () => (
      <DownloadItems
        items={season}
        choices={choices}
        MissingDownloadIconComponent={() => <></>}
        DownloadedIconComponent={() => <></>}
      />
    );
    const { rerender } = await render(sheet());
    await openSheet();
    await fireEvent.press(screen.getByTestId("download-choice-season"));
    await fireEvent.press(screen.getByRole("switch"));

    mockDownloadedItems = [{ item: SEASON[1] }];
    await rerender(sheet());

    expect(isPicked("season")).toBe(true);
    expect(screen.getByRole("switch").props.accessibilityState.checked).toBe(
      true,
    );
    await confirmDownload("item_card.download.download_episodes");
    expect(sent()).toEqual([]);
  });

  test("a season's size leaves out what unwatched only does", async () => {
    const sized = (number: number, Played: boolean): BaseItemDto => ({
      ...episode(number),
      UserData: { Key: "", Played },
      MediaSources: [
        { Id: `source-${number}`, Size: number * 1e9, MediaStreams: [] },
      ],
    });
    const season = [sized(1, true), sized(2, false), sized(4, false)];
    await renderChoices(
      [
        { kind: "episode", items: [season[1]] },
        { kind: "season", items: season },
      ],
      season,
    );
    await fireEvent.press(screen.getByTestId("download-choice-season"));
    expect(sizeShown()).toBe("7 GB");
    await fireEvent.press(screen.getByRole("switch"));
    expect(sizeShown()).toBe("6 GB");
  });

  // Max still transcodes what the download profile refuses, such as surround
  // sound when the audio is set to stereo.
  test("the file's own size goes once the server says it would transcode", async () => {
    jest
      .mocked(getDownloadDecision)
      .mockResolvedValue({ kind: "transcode", reasons: [] });
    const sized: BaseItemDto = {
      ...SEASON[1],
      MediaSources: [{ Id: "source-2", Size: 1e9, MediaStreams: [] }],
    };
    await renderChoices([{ kind: "episode", items: [sized] }], [sized]);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(0);
    });
    expect(
      screen.getByText("item_card.download.decision_transcode_no_reason"),
    ).toBeTruthy();
    expect(sizeShown()).toBeUndefined();
  });

  test("an episode's size is that of the version picked, a season's is not", async () => {
    const versions: BaseItemDto = {
      ...SEASON[1],
      MediaSources: [
        { Id: "small", Name: "Small", Size: 1e9, MediaStreams: [] },
        { Id: "large", Name: "Large", Size: 9e9, MediaStreams: [] },
      ],
    };
    const other: BaseItemDto = {
      ...SEASON[0],
      MediaSources: [{ Id: "other", Size: 1e9, MediaStreams: [] }],
    };
    await renderChoices(
      [
        { kind: "episode", items: [versions] },
        { kind: "season", items: [other, versions] },
      ],
      [other, versions],
    );
    expect(sizeShown()).toBe("2 GB");
    await fireEvent.press(screen.getByTestId("download-choice-episode"));
    expect(sizeShown()).toBe("1 GB");
    await fireEvent.press(screen.getByText("Large"));
    expect(sizeShown()).toBe("9 GB");
    await fireEvent.press(screen.getByTestId("download-choice-season"));
    expect(sizeShown()).toBe("2 GB");
  });

  test("unwatched only opens on a choice that has unwatched episodes", async () => {
    const seen = SEASON.slice(0, 2).map((item) => ({
      ...item,
      UserData: { Key: "", Played: true },
    }));
    mockDownloadedItems = [{ item: seen[1] }];
    await renderChoices(
      [
        { kind: "episode", items: [seen[1]] },
        { kind: "season", items: seen },
        { kind: "series", items: [...seen, SEASON[2]] },
      ],
      [...seen, SEASON[2]],
    );
    expect(isPicked("season")).toBe(true);
    await fireEvent.press(screen.getByRole("switch"));
    expect(isPicked("series")).toBe(true);
    await confirmDownload("item_card.download.download_episodes");
    expect(sent()).toEqual(["episode-3"]);
  });
});

describe("DownloadItems, picking seasons", () => {
  const GERMAN = { Type: "Audio" as const, Index: 2, Language: "ger" };
  /** 2 GB each; German audio in the first two seasons only. */
  const of = (season: number, number: number): BaseItemDto => ({
    ...episode(number),
    Id: `s${season}e${number}`,
    SeriesName: "Harbor Lights",
    SeasonId: `season-${season}`,
    SeasonName: `Season ${season}`,
    ParentIndexNumber: season,
    IndexNumber: number,
    MediaSources: [
      {
        Id: `source-s${season}e${number}`,
        Size: 2e9,
        Bitrate: 20e6,
        RunTimeTicks: 20_000_000_000,
        DefaultAudioStreamIndex: 1,
        DefaultSubtitleStreamIndex: -1,
        MediaStreams: [
          { Type: "Audio", Index: 1, Language: "eng" },
          ...(season < 3 ? [GERMAN] : []),
          { Type: "Subtitle", Index: 3, Language: "swe" },
        ],
      },
    ],
  });
  const SHOW = [1, 2, 3].flatMap((season) => [of(season, 1), of(season, 2)]);
  const target = SHOW[2];
  const sheet = (show = SHOW) => (
    <DownloadItems
      items={show}
      choices={seriesDownloadChoices(show, target)}
      MissingDownloadIconComponent={() => <></>}
      DownloadedIconComponent={() => <></>}
    />
  );
  const open = async (show?: BaseItemDto[]) => {
    const view = await render(sheet(show));
    await openSheet();
    return view;
  };
  // The tab reads the same.
  const seasonsRow = { name: "item_card.seasons" };
  const seasons = () =>
    screen.getByRole("button", seasonsRow).props.accessibilityValue.text;
  const listSeasons = () =>
    fireEvent.press(screen.getByRole("button", seasonsRow));
  const row = (season: number) =>
    screen.getByTestId(`download-season-season-${season}-press`);
  const tab = (kind: DownloadChoice["kind"]) =>
    fireEvent.press(screen.getByTestId(`download-choice-${kind}`));
  const choose = () =>
    fireEvent.press(screen.getByText("item_card.download.choose_seasons"));
  const sent = () =>
    mockStartBackgroundDownload.mock.calls.map(([, item]) => item.Id);
  const button = () =>
    screen.getAllByText(/^item_card\.download\.download_episodes?$/).at(-1)!;

  beforeEach(() => {
    jest.mocked(getDownloadStreamUrl).mockResolvedValue({
      url: "http://server/download",
      sessionId: null,
      mediaSource: MEDIA_SOURCE,
    });
  });

  test("opens on the season Play is on, and downloads the ones ticked", async () => {
    await open();
    expect(seasons()).toBe("Season 2");
    await listSeasons();
    expect(row(2).props.accessibilityState.checked).toBe(true);
    await fireEvent.press(row(3));
    await choose();
    expect(seasons()).toBe("2, 3");
    await confirmDownload();
    expect(sent()).toEqual(["s2e1", "s2e2", "s3e1", "s3e2"]);
  });

  // One asked for before can still be on its way to the queue.
  test("a season that leaves while the list is open is not chosen", async () => {
    await open();
    await listSeasons();
    expect(row(2).props.accessibilityState.checked).toBe(true);
    await act(async () => {
      getDefaultStore().set(
        queueAtom,
        SHOW.slice(2, 4).map((item) => ({ id: item.Id!, item }) as never),
      );
    });
    await choose();
    // Nothing is ticked any more, so the list stays.
    expect(row(2).props.accessibilityState.checked).toBe(false);
    await fireEvent.press(row(3));
    await choose();
    expect(seasons()).toBe("Season 3");
  });

  test("going back leaves the seasons as they were", async () => {
    await open();
    await listSeasons();
    await fireEvent.press(row(3));
    await fireEvent.press(screen.getByTestId("download-seasons-back"));
    expect(seasons()).toBe("Season 2");
    await listSeasons();
    expect(row(3).props.accessibilityState.checked).toBe(false);
  });

  test("no season ticked is nothing to choose", async () => {
    await open();
    await listSeasons();
    await fireEvent.press(row(2));
    await choose();
    expect(screen.getByTestId("download-seasons-back")).toBeTruthy();
  });

  test("a season on the device cannot be ticked, and the next one is offered", async () => {
    mockDownloadedItems = [{ item: SHOW[2] }, { item: SHOW[3] }];
    await open();
    expect(seasons()).toBe("Season 3");
    await listSeasons();
    expect(row(2).props.accessibilityState).toMatchObject({
      checked: false,
      disabled: true,
    });
    expect(row(2).props.accessibilityLabel).toBe(
      "Season 2, home.downloads.live_activity.completed",
    );
  });

  test("starts from the season of the page again the next time", async () => {
    await open();
    await listSeasons();
    await fireEvent.press(row(1));
    await choose();
    expect(seasons()).toBe("1, 2");
    await act(async () => mockSheetProps.onDismiss?.());
    await openSheet();
    expect(seasons()).toBe("Season 2");
  });

  test("a series of one season has no seasons to pick", async () => {
    await open(SHOW.slice(2, 4));
    expect(screen.queryByRole("button", seasonsRow)).toBeNull();
    expect(
      screen.getByTestId("download-choice-season").props.accessibilityLabel,
    ).toBe("Season 2");
  });

  // A track is one episode's; what is meant by picking it is its language.
  test("a language picked for the episode goes to the seasons and back", async () => {
    await open();
    await tab("episode");
    await fireEvent.press(screen.getByText("Track 2"));
    await fireEvent.press(screen.getByText("Track 3"));
    await tab("series");
    expect(settingOf("item_card.audio")).toBe(
      "ger, item_card.download.episodes_get",
    );
    expect(settingOf("player.menu.subtitles")).toBe("swe");
    await tab("episode");
    expect(settingOf("item_card.audio")).toBe("Track 2");
    await confirmDownload();
    expect(mockStartBackgroundDownload.mock.lastCall?.slice(4, 6)).toEqual([
      2, 3,
    ]);
  });

  describe("and what they weigh", () => {
    // The spec's device has 10 GB left.
    test("turns down what does not fit, and says so", async () => {
      await open();
      expect(sizeShown()).toBe("4 GB");
      expect(screen.getByText("item_card.download.free_space")).toBeTruthy();

      await tab("series");
      expect(sizeShown()).toBe("12 GB");
      expect(
        screen.getByText("item_card.download.not_enough_space"),
      ).toBeTruthy();
      // The server says each comes down as it is.
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
      await fireEvent.press(button());
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
      expect(sent()).toEqual([]);
    });

    // The server may convert it to something smaller: it could not be asked.
    test("only warns when the server could not say what comes down", async () => {
      jest.mocked(getDownloadDecision).mockRejectedValue(new Error("offline"));
      await open();
      await tab("series");
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
      expect(
        screen.getByText("item_card.download.not_enough_space"),
      ).toBeTruthy();
      await confirmDownload();
      expect(sent()).toHaveLength(6);
    });

    // Six of the seven are known to come down as they are: 12 GB.
    test("turns down what is known not to fit, whatever the rest weighs", async () => {
      const unknown = of(4, 1);
      jest.mocked(getDownloadDecision).mockImplementation(async ({ item }) => {
        if (item?.Id === unknown.Id) throw new Error("offline");
        return { kind: "direct" };
      });
      await open([...SHOW, unknown]);
      await tab("series");
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
      await fireEvent.press(button());
      await act(async () => {
        await jest.runOnlyPendingTimersAsync();
      });
      expect(sent()).toEqual([]);
      expect(
        screen.getByText("item_card.download.not_enough_space"),
      ).toBeTruthy();
    });

    // It is the most a conversion weighs: refusing on it would be a guess.
    test("only warns when an estimate does not fit", async () => {
      await open(SHOW.concat([4, 5, 6].map((season) => of(season, 1))));
      await tab("series");
      await fireEvent.press(screen.getByText(/^8 Mbps/));
      expect(sizeShown()).toBe("≈ 19.8 GB");
      expect(
        screen.getByText("item_card.download.not_enough_space"),
      ).toBeTruthy();
      await confirmDownload();
      expect(sent()).toHaveLength(9);
    });

    test.each([
      ["the original", /^item_card\.download\.original_quality/, undefined],
      ["a lower quality", /^4 Mbps/, "/transcode"],
    ])(
      "the card says the same of %s",
      async (_name, quality, TranscodingUrl) => {
        jest.mocked(getDownloadStreamUrl).mockImplementation(
          async ({ item }) =>
            ({
              url: "http://server/file",
              mediaSource: { ...item?.MediaSources?.[0], TranscodingUrl },
            }) as never,
        );
        await open();
        await tab("episode");
        await fireEvent.press(screen.getByText(quality));
        const said = sizeShown();
        expect(said).toMatch(TranscodingUrl ? /^≈ \d/ : /^\d/);
        await confirmDownload();

        const [, item, mediaSource, maxBitrate] =
          mockStartBackgroundDownload.mock.lastCall!;
        await render(
          <DownloadCard
            process={
              {
                id: item.Id,
                status: "downloading",
                progress: 0,
                bytesDownloaded: 1e6,
                item,
                mediaSource,
                maxBitrate,
              } as JobStatus
            }
          />,
        );
        expect(screen.getByText(`1 MB / ${said}`)).toBeTruthy();
      },
    );

    test("offers no quality at or above that of the files", async () => {
      const light = SHOW.map((item) => ({
        ...item,
        MediaSources: [{ ...item.MediaSources![0], Bitrate: 2e6 }],
      }));
      await open(light);
      expect(screen.queryByText(/^[34] Mbps/)).toBeNull();
      expect(screen.getByText(/^1\.5 Mbps/)).toBeTruthy();
    });
  });
});
