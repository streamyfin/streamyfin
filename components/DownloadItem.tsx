import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  type BottomSheetFooterProps,
  type BottomSheetHandleProps,
} from "@gorhom/bottom-sheet";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { type Href } from "expo-router";
import { t } from "i18next";
import { atom, useAtom } from "jotai";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  BackHandler,
  Platform,
  StyleSheet,
  useWindowDimensions,
  View,
  type ViewProps,
} from "react-native";
import { toast } from "sonner-native";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { HEADER_ICON_SIZE } from "@/components/common/HeaderButton";
import { HeaderIcon } from "@/components/common/HeaderIcon";
import { SheetScrollView } from "@/components/common/SheetContent";
import { RowText } from "@/components/settings/rows/RowFrame";
import { SwitchRow } from "@/components/settings/rows/SwitchRow";
import { Colors } from "@/constants/Colors";
import type { Bitrate } from "@/constants/Playback";
import {
  TINTED_ROUND_BUTTON_COLOR,
  TINTED_ROUND_BUTTON_SIZE,
} from "@/constants/TintedPage";
import { SHEET_MAX_HEIGHT_RATIO } from "@/constants/Values";
import useRouter from "@/hooks/useAppRouter";
import useDefaultPlaySettings from "@/hooks/useDefaultPlaySettings";
import { useDownloadDecisions } from "@/hooks/useDownloadDecisions";
import { useDownload } from "@/providers/DownloadProvider";
import { NO_SUBTITLES, pickOf } from "@/providers/Downloads/downloadLanguages";
import {
  buildDownloadRequest,
  downloadTracksFor,
  lacksMediaSource,
  type SelectedOptions,
} from "@/providers/Downloads/downloadRequest";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { queueAtom } from "@/utils/atoms/queue";
import { useSettings } from "@/utils/atoms/settings";
import { toDownloadBitrate } from "@/utils/bitrate";
import {
  downloadSizeLabel,
  exceedsBitrate,
  readableDownloadSize,
  type SizeOfDownload,
  sizeOfDownload,
  sizeOfDownloads,
} from "@/utils/downloadSize";
import { freeSpace } from "@/utils/downloads/freeSpace";
import {
  type DownloadChoice,
  type DownloadSeason,
  downloadSeasons,
  seasonKey,
  seasonNumbers,
  startingSeason,
  versionToDownload,
} from "@/utils/downloads/seriesDownloadChoices";
import { episodeCode } from "@/utils/episodeLabel";
import type { LanguagePicks } from "@/utils/jellyfin/getDefaultPlaySettings";
import { getDownloadStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import {
  type TrackPicks,
  tracksOnVersion,
} from "@/utils/jellyfin/tracksOnVersion";
import { logAndCaptureError, writeToLog } from "@/utils/log";
import { seasonLabel } from "@/utils/seasonLabel";
import { SUBTITLES_OFF } from "@/utils/subtitles/subtitleIndex";
import { withClassName } from "@/utils/withClassName";
import { AudioTrackSelector } from "./AudioTrackSelector";
import { BitrateSelector } from "./BitrateSelector";
import { Button } from "./Button";
import {
  SingleItemDownloadedIcon,
  SingleItemDownloadIcon,
} from "./common/DownloadIcons";
import { DownloadDecisionSummary } from "./downloads/DownloadDecisionSummary";
import { DownloadLanguagePickers } from "./downloads/DownloadLanguages";
import {
  DownloadSeasonFooter,
  DownloadSeasonHeader,
  DownloadSeasonList,
  type SeasonDraftAtom,
} from "./downloads/DownloadSeasonList";
import { DownloadTabs } from "./downloads/DownloadTabs";
import { SheetCard, SheetLinkRow, SheetRow } from "./downloads/SheetRows";
import { Loader } from "./Loader";
import { MediaSourceSelector } from "./MediaSourceSelector";
import ProgressCircle from "./ProgressCircle";
import { RoundButton } from "./RoundButton";
import { SubtitleTrackSelector } from "./SubtitleTrackSelector";

/**
 * The progress ring is drawn well under `HEADER_ICON_SIZE`. A stroked circle
 * fills its box edge to edge where a glyph's strokes leave gaps, so at an equal
 * size the ring reads heavier than the icons beside it.
 *
 * Diameter and stroke are separate knobs: shrinking the circle alone leaves a
 * chunkier-looking ring, and thinning the stroke alone does not make it smaller.
 * The stroke is an absolute width rather than a share of the diameter, so
 * resizing the ring does not change its weight.
 *
 * Keep the diameter a whole point. The library draws the stroke tangent to the
 * SVG's edge — `radius` is `size / 2 - width / 2`, so the outer edge lands
 * exactly on the boundary with no slack — and a fractional size rounds to
 * device pixels unevenly, shaving that edge into a visible cutoff.
 */
const PROGRESS_RING_SCALE = 0.79;
const PROGRESS_RING_SIZE = Math.round(HEADER_ICON_SIZE * PROGRESS_RING_SCALE);
const PROGRESS_RING_WIDTH = 2.5;

/** One object, so that nothing picked stays the same from render to render. */
const NO_LANGUAGES: LanguagePicks = {};
const PENDING_BUTTON = { opacity: 0.5 };
const PAGE_BUTTON = {
  width: TINTED_ROUND_BUTTON_SIZE,
  height: TINTED_ROUND_BUTTON_SIZE,
  borderRadius: TINTED_ROUND_BUTTON_SIZE / 2,
  backgroundColor: TINTED_ROUND_BUTTON_COLOR,
};

/**
 * The parts of a series in the order the sheet opens on one: the season Play is
 * on, or what is left once that is on the device.
 */
const OPENING_ORDER = ["season", "series", "episode"] as const;

/** What the sheet is about, under its title. */
const subjectOf = (
  [first]: BaseItemDto[],
  { isPartOfSeries, isBatch }: { isPartOfSeries: boolean; isBatch: boolean },
): string => {
  if (!first) return "";
  if (first.Type !== "Episode") return first.Name ?? "";
  if (isPartOfSeries) return first.SeriesName ?? "";
  return (
    isBatch
      ? [
          first.SeriesName,
          seasonLabel(t, first.SeasonName, first.ParentIndexNumber),
        ]
      : [episodeCode(first, " "), first.Name]
  )
    .filter(Boolean)
    .join(" · ");
};

export type { SelectedOptions };

interface DownloadProps extends ViewProps {
  items: BaseItemDto[];
  MissingDownloadIconComponent: () => React.ReactElement;
  DownloadedIconComponent: () => React.ReactElement;
  /** What the button is called for screen readers. */
  title?: string;
  size?: "default" | "large";
  buttonStyle?: ViewProps["style"];
  /** Parts of `items` to pick from in the sheet, which opens on the season. */
  choices?: DownloadChoice[];
  /** What to download from is still on its way: the sheet waits for it. */
  isPending?: boolean;
}

const BaseDownloadItems: React.FC<DownloadProps> = ({
  items: allItems,
  MissingDownloadIconComponent,
  DownloadedIconComponent,
  title = "Download",
  size = "default",
  buttonStyle,
  choices,
  isPending = false,
  ...props
}) => {
  // The widest choice holds all there is to fetch: `items` can have episodes
  // with no file, which would never count as downloaded.
  const items = choices?.at(-1)?.items ?? allItems;
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const [queue, _setQueue] = useAtom(queueAtom);
  const { settings } = useSettings();
  const router = useRouter();
  const [downloadUnwatchedOnly, setDownloadUnwatchedOnly] = useState(false);

  const { processes, startBackgroundDownload, downloadedItems } = useDownload();
  const downloadedFiles = downloadedItems;

  const [sheetOptions, setSelectedOptions] = useState<
    SelectedOptions | undefined
  >(undefined);
  // Kept apart from the options, which start over with another choice, and only
  // for these items: another episode or season starts from the default. The
  // smallest choice is the episode Play starts, the widest never changes.
  const [pickedBitrate, setPickedBitrate] = useState<{
    bitrate: Bitrate;
    itemId?: string;
  }>();
  const firstItemId = (choices?.[0]?.items ?? items)[0]?.Id;
  const selectedOptions = useMemo(
    () =>
      sheetOptions && pickedBitrate && pickedBitrate.itemId === firstItemId
        ? { ...sheetOptions, bitrate: pickedBitrate.bitrate }
        : sheetOptions,
    [sheetOptions, pickedBitrate, firstItemId],
  );
  // A default is not a choice, so only a picked track follows a version change.
  const [picks, setPicks] = useState<TrackPicks>({});
  // Several episodes share no track, so for them a language is picked. Kept
  // from one choice to the next, and for these items only, as the quality is.
  const [pickedLanguages, setPickedLanguages] = useState<{
    languages: LanguagePicks;
    itemId?: string;
  }>();
  const languages =
    pickedLanguages?.itemId === firstItemId && pickedLanguages
      ? pickedLanguages.languages
      : NO_LANGUAGES;

  const userCanDownload = useMemo(
    () => user?.Policy?.EnableContentDownloading,
    [user],
  );

  const bottomSheetModalRef = useRef<BottomSheetModal>(null);

  // The direct-or-transcode checks run only while the sheet is open.
  const [sheetOpen, setSheetOpen] = useState(false);

  const handlePresentModalPress = useCallback(() => {
    setSheetOpen(true);
    bottomSheetModalRef.current?.present();
  }, []);

  const handleSheetChanges = useCallback((_index: number) => {
    // Modal state tracking handled by BottomSheetModal
  }, []);

  const closeModal = useCallback(() => {
    bottomSheetModalRef.current?.dismiss();
  }, []);

  const itemIds = useMemo(() => items.map((i) => i.Id), [items]);

  const isDownloaded = useCallback(
    (id: string | undefined) =>
      !!downloadedFiles?.some((f) => f.item.Id === id),
    [downloadedFiles],
  );

  // As one string, which a download's progress leaves as it is.
  const onItsWayIds = [
    ...processes.map((p) => p.item.Id),
    ...queue.map((q) => q.item.Id),
  ].join();
  const isOnItsWay = useMemo(() => {
    const ids = new Set(onItsWayIds.split(","));
    return (id: string | undefined) => !!id && ids.has(id);
  }, [onItsWayIds]);
  // One on its way is refused when asked for again, so it is not offered.
  const isLeft = useCallback(
    ({ Id }: BaseItemDto) => !isDownloaded(Id) && !isOnItsWay(Id),
    [isDownloaded, isOnItsWay],
  );

  const [pickedChoice, setPickedChoice] = useState<DownloadChoice["kind"]>();
  // The seasons ticked in the list, for these items only, as the quality is.
  const [pickedSeasons, setPickedSeasons] = useState<{
    keys: string[];
    itemId?: string;
  }>();
  const isPicking = pickedSeasons?.itemId === firstItemId;
  // With "Unwatched only" on, a season seen to its end has none to download.
  const isWanted = useCallback(
    (item: BaseItemDto) =>
      isLeft(item) && !(downloadUnwatchedOnly && item.UserData?.Played),
    [isLeft, downloadUnwatchedOnly],
  );
  const seasons = useMemo(() => {
    const series = choices?.find(({ kind }) => kind === "series");
    return series ? downloadSeasons(series.items) : [];
  }, [choices]);
  const currentEpisode = choices?.find(({ kind }) => kind === "season")
    ?.items[0];
  const currentSeason = currentEpisode && seasonKey(currentEpisode);
  const chosenSeasons = useMemo(() => {
    const some =
      (test: (item: BaseItemDto) => boolean) => (s: DownloadSeason) =>
        s.items.some(test);
    // One whose last episode has come down since has nothing left to offer.
    const picked = seasons.filter(
      (s) =>
        isPicking && pickedSeasons?.keys.includes(s.key) && some(isLeft)(s),
    );
    if (picked.length > 0) return picked;
    const start =
      startingSeason(seasons, currentSeason, some(isWanted)) ??
      startingSeason(seasons, currentSeason, some(isLeft)) ??
      seasons.find(({ key }) => key === currentSeason);
    return start ? [start] : [];
  }, [seasons, currentSeason, isPicking, pickedSeasons, isLeft, isWanted]);
  // A series of one season has none to pick.
  const hasSeasons = seasons.length > 1;
  const shownChoices = useMemo(
    () =>
      choices?.map((c) =>
        c.kind === "season" && hasSeasons
          ? { ...c, items: chosenSeasons.flatMap(({ items }) => items) }
          : c,
      ),
    [choices, hasSeasons, chosenSeasons],
  );
  const hasLeft = (choice: DownloadChoice) => choice.items.some(isLeft);
  const hasSomeToDownload = ({ kind, items }: DownloadChoice) =>
    items.some(kind === "episode" ? isLeft : isWanted);
  const inOpeningOrder = (test: (choice: DownloadChoice) => boolean) =>
    OPENING_ORDER.flatMap(
      (kind) => shownChoices?.filter((c) => c.kind === kind) ?? [],
    ).find(test);
  // A pick whose last episode has come down since has nothing left to offer.
  const choice =
    shownChoices?.find((c) => c.kind === pickedChoice && hasLeft(c)) ??
    inOpeningOrder(hasSomeToDownload) ??
    inOpeningOrder(hasLeft) ??
    shownChoices?.at(-1);
  // What the sheet is about. The button outside it stays about all of `items`.
  const sheetItems = choice?.items ?? items;
  // Not by how many are left: a season with one episode to go is still one.
  const isBatch = choice ? choice.kind !== "episode" : sheetItems.length > 1;

  const itemsNotDownloaded = useMemo(
    () => sheetItems.filter(isLeft),
    [sheetItems, isLeft],
  );

  // The sheet offers a source and tracks when one item is left to download,
  // and that item is the one they are for. In a season with the rest already
  // downloaded it is rarely the first of the list.
  const optionsItem =
    itemsNotDownloaded.length === 1 ? itemsNotDownloaded[0] : sheetItems[0];

  const {
    defaultAudioIndex,
    defaultBitrate: defaultPlaybackBitrate,
    defaultMediaSource,
    defaultSubtitleIndex,
    isAudioPicked,
    isSubtitlePicked,
  } = useDefaultPlaySettings(
    optionsItem,
    settings,
    // Picked for several, and still wanted when the choice comes down to one.
    itemsNotDownloaded.length === 1 ? languages : undefined,
  );
  // The sheet offers no Auto: a download is made at Max instead.
  const defaultBitrate = toDownloadBitrate(defaultPlaybackBitrate);

  // Initialize selectedOptions with default values
  useEffect(() => {
    setSelectedOptions(() => ({
      bitrate: defaultBitrate,
      mediaSource: defaultMediaSource ?? undefined,
      subtitleIndex: defaultSubtitleIndex ?? -1,
      audioIndex: defaultAudioIndex,
    }));
    // A track in a picked language is a pick, which follows a version change.
    const pickOf = (index: number | undefined) =>
      defaultMediaSource && index !== undefined
        ? { source: defaultMediaSource, index }
        : undefined;
    setPicks({
      audio: isAudioPicked ? pickOf(defaultAudioIndex) : undefined,
      subtitle: isSubtitlePicked ? pickOf(defaultSubtitleIndex) : undefined,
    });
  }, [
    defaultAudioIndex,
    defaultBitrate,
    defaultSubtitleIndex,
    defaultMediaSource,
    isAudioPicked,
    isSubtitlePicked,
  ]);

  const pickTrack = (kind: keyof TrackPicks, index: number) => {
    setSelectedOptions(
      (prev) =>
        prev && {
          ...prev,
          [kind === "audio" ? "audioIndex" : "subtitleIndex"]: index,
        },
    );
    const source = selectedOptions?.mediaSource;
    if (source) setPicks((prev) => ({ ...prev, [kind]: { source, index } }));
  };

  const itemsToDownload = useMemo(() => {
    // The switch is there for several items, and only counts for them.
    if (downloadUnwatchedOnly && isBatch) {
      return itemsNotDownloaded.filter((item) => !item.UserData?.Played);
    }
    return itemsNotDownloaded;
  }, [itemsNotDownloaded, downloadUnwatchedOnly, isBatch]);

  const decisionRequests = useMemo(() => {
    // Closed, a season's download buttons subscribe to nothing: every
    // episode that finishes would otherwise cost each of them a commit.
    if (!sheetOpen) return [];
    if (!api || !user?.Id || !selectedOptions) return [];
    // Download is refused for this account, so there is nothing to preview.
    if (userCanDownload !== true) return [];
    // Turned down when confirmed, so there is nothing to ask the server about.
    if (
      lacksMediaSource(itemsNotDownloaded.length, selectedOptions.mediaSource)
    ) {
      return [];
    }
    return itemsToDownload.map((item) =>
      buildDownloadRequest({
        api,
        userId: user.Id!,
        item,
        batch: itemsNotDownloaded.length > 1,
        selected: selectedOptions,
        languages,
        defaultBitrate,
        settings,
      }),
    );
  }, [
    sheetOpen,
    api,
    user?.Id,
    userCanDownload,
    selectedOptions,
    itemsNotDownloaded.length,
    itemsToDownload,
    languages,
    defaultBitrate,
    settings,
  ]);
  const decisions = useDownloadDecisions(decisionRequests, sheetOpen);

  // Swipe, backdrop or Download: whatever closed it, nothing more is asked.
  // Disabling the checks cancels this sheet's, not another open sheet's.
  // The next time it opens on the first choice again, the one the page is on.
  const handleSheetDismiss = useCallback(() => {
    setSheetOpen(false);
    setPickedChoice(undefined);
    setPickedSeasons(undefined);
    setListsSeasons(false);
  }, []);

  // Whether the seasons to tick are in the sheet, in place of its options.
  const [listsSeasons, setListsSeasons] = useState(false);
  const [draftAtom] = useState<SeasonDraftAtom>(() => atom<string[]>([]));
  const [draft, setDraft] = useAtom(draftAtom);

  // A track picked for one item is the wish for its language, once several are
  // to come: they share no track.
  const keepPickedTracks = () => {
    if (itemsNotDownloaded.length !== 1) return;
    const streamOf = (pick: TrackPicks["audio"]) =>
      pick?.source.MediaStreams?.find(({ Index }) => Index === pick.index);
    const audio = pickOf(streamOf(picks.audio), "audio");
    const subtitle =
      picks.subtitle?.index === SUBTITLES_OFF
        ? NO_SUBTITLES
        : pickOf(streamOf(picks.subtitle), "subtitle");
    if (!audio && !subtitle) return;
    setPickedLanguages({
      languages: {
        audio: audio ?? languages.audio,
        subtitle: subtitle ?? languages.subtitle,
      },
      itemId: firstItemId,
    });
  };
  const selectChoice = (kind: DownloadChoice["kind"]) => {
    if (kind === choice?.kind) return;
    keepPickedTracks();
    setPickedChoice(kind);
  };

  const openSeasons = () => {
    setDraft(chosenSeasons.map(({ key }) => key));
    setListsSeasons(true);
  };
  // One asked for before can reach the queue while the list is open: it is no
  // longer one to choose.
  useEffect(() => {
    if (!listsSeasons) return;
    const isOpen = (key: string) =>
      seasons.some((s) => s.key === key && s.items.some(isLeft));
    setDraft((keys) => (keys.every(isOpen) ? keys : keys.filter(isOpen)));
  }, [listsSeasons, seasons, isLeft, setDraft]);
  const closeSeasons = useCallback(() => setListsSeasons(false), []);
  const chooseSeasons = () => {
    keepPickedTracks();
    setPickedChoice("season");
    setPickedSeasons({ keys: draft, itemId: firstItemId });
    setListsSeasons(false);
  };
  // The library mounts a footer again whenever it is another component.
  const chooseRef = useRef(chooseSeasons);
  useEffect(() => {
    chooseRef.current = chooseSeasons;
  });
  const renderSeasonFooter = useCallback(
    (props: BottomSheetFooterProps) => (
      <DownloadSeasonFooter
        {...props}
        draftAtom={draftAtom}
        onChoose={() => chooseRef.current()}
      />
    ),
    [draftAtom],
  );

  const renderSeasonHeader = useCallback(
    (props: BottomSheetHandleProps) => (
      <DownloadSeasonHeader
        {...props}
        indicatorStyle={styles.handle}
        onBack={closeSeasons}
      />
    ),
    [closeSeasons],
  );

  // Android's back goes a step back in the sheet, then closes it: the page
  // under it would go instead.
  useEffect(() => {
    if (Platform.OS !== "android" || !sheetOpen) return;
    const { remove } = BackHandler.addEventListener("hardwareBackPress", () => {
      if (listsSeasons) closeSeasons();
      else closeModal();
      return true;
    });
    return remove;
  }, [sheetOpen, listsSeasons, closeSeasons, closeModal]);

  const { height: windowHeight } = useWindowDimensions();

  // A version is picked for a single item only.
  const pickedSource =
    itemsNotDownloaded.length === 1 ? selectedOptions?.mediaSource : undefined;
  // What the server said of the download as it is chosen now.
  const isTranscoded = new Map(
    decisions.items.map(({ item, decision }) => [
      item.Id,
      decision && decision.kind === "transcode",
    ]),
  );
  /** What `items` weigh at a quality, nothing when that cannot be told. */
  const weigh = (
    items: BaseItemDto[],
    bitrate = selectedOptions?.bitrate,
  ): SizeOfDownload | undefined => {
    const isChosen = bitrate?.key === selectedOptions?.bitrate.key;
    return sizeOfDownloads(
      items.map((item) =>
        sizeOfDownload(item, versionToDownload(item, pickedSource), {
          maxBitrate: bitrate?.value,
          isTranscoded: isChosen ? isTranscoded.get(item.Id) : undefined,
        }),
      ),
    );
  };
  const sizeLabel = (size: SizeOfDownload | undefined) =>
    size && downloadSizeLabel(t, size);
  const seasonDetail = ({ items }: DownloadSeason) => {
    const wanted = items.filter(isWanted);
    if (wanted.length === 0) return t("item_card.download.all_watched");
    return [
      t("item_card.download.episodes", { count: wanted.length }),
      sizeLabel(weigh(wanted)),
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const seasonsValue =
    chosenSeasons.length === 1
      ? seasonLabel(
          t,
          chosenSeasons[0].items[0].SeasonName,
          chosenSeasons[0].items[0].ParentIndexNumber,
        )
      : (seasonNumbers(seasons, chosenSeasons) ??
        t("item_card.download.seasons", { count: chosenSeasons.length }));

  const free = sheetOpen ? freeSpace() : undefined;
  const totalSize = sheetOpen ? weigh(itemsToDownload) : undefined;
  // What comes down for certain: the files the server sends as they are.
  const certainSize = itemsToDownload.reduce((bytes, item) => {
    const size = isTranscoded.get(item.Id) === false && weigh([item]);
    return size && !size.isEstimate ? bytes + size.bytes : bytes;
  }, 0);
  // Download is refused on that alone. An estimate is the most a file can
  // weigh, and often well over what it does, and a file the server has not
  // answered for may be converted to something smaller: those only warn.
  const isTooLarge = free !== undefined && certainSize > free;
  const sizeNeeded =
    totalSize ??
    (isTooLarge ? { bytes: certainSize, isEstimate: false } : undefined);
  const isShortOfSpace =
    sizeNeeded !== undefined && free !== undefined && sizeNeeded.bytes > free;

  const downloadLabel = () => {
    if (isBatch) {
      return t("item_card.download.download_episodes", {
        count: itemsToDownload.length,
      });
    }
    const type = sheetItems[0]?.Type;
    if (type === "Episode") return t("item_card.download.download_episode");
    if (type === "Movie") return t("item_card.download.download_movie");
    return t("item_card.download.download_button");
  };

  const allItemsDownloaded = useMemo(() => {
    if (items.length === 0) return false;
    return items.every((i) => isDownloaded(i.Id));
  }, [items, isDownloaded]);
  const itemsProcesses = useMemo(
    () =>
      processes?.filter((p) => p?.item?.Id && itemIds.includes(p.item.Id)) ||
      [],
    [processes, itemIds],
  );

  const itemsInProgressOrQueued = useMemo(() => {
    const inProgress = itemsProcesses.length;
    const inQueue = queue.filter((q) => itemIds.includes(q.item.Id)).length;
    return inProgress + inQueue;
  }, [itemsProcesses, queue, itemIds]);

  // A series can have one episode on its way, picked alone in the sheet.
  const showsOneItem =
    itemIds.length === 1 || (!!choices && itemsInProgressOrQueued === 1);

  const progress = useMemo(() => {
    if (showsOneItem)
      return itemsProcesses.reduce((acc, p) => acc + (p.progress || 0), 0);
    return (
      ((itemIds.length -
        queue.filter((q) => itemIds.includes(q.item.Id)).length) /
        itemIds.length) *
      100
    );
  }, [queue, itemsProcesses, itemIds, showsOneItem]);

  const itemsQueued = useMemo(() => {
    const left = items.filter((i) => !isDownloaded(i.Id));
    return (
      left.length > 0 &&
      left.every((p) => queue.some((q) => p.Id === q.item.Id))
    );
  }, [queue, items, isDownloaded]);

  const navigateToDownloads = () => router.push("/downloads");

  const onDownloadedPress = () => {
    const firstItem = items?.[0];
    router.push(
      firstItem.Type !== "Episode"
        ? "/downloads"
        : ({
            pathname: "/series/[id]",
            params: {
              id: firstItem.SeriesId!,
              seasonIndex: firstItem.ParentIndexNumber?.toString(),
              offline: "true",
            },
          } as Href),
    );
  };

  const initiateDownload = useCallback(
    async (...items: BaseItemDto[]) => {
      if (!api || !user?.Id || items.some((p) => !p.Id)) {
        throw new Error(
          "DownloadItem ~ initiateDownload: No api or user or item",
        );
      }
      // Reachable by pressing download, unlike the broken state above: the
      // user is told and nothing is reported. The local log keeps what kind of
      // item it was.
      if (
        lacksMediaSource(
          itemsNotDownloaded.length,
          selectedOptions?.mediaSource,
        )
      ) {
        writeToLog("WARN", "Download turned down: item has no media source", {
          itemType: items[0]?.Type,
        });
        toast.error(t("home.downloads.toasts.no_media_source_to_download"));
        return;
      }
      // One time for the whole batch, before the wait for each episode's turn: a
      // track picked in the player since then wins over the languages here.
      const askedAt = Date.now();
      const downloadDetailsPromises = items.map(async (item) => {
        // Ensure the snapshot we store offline carries the Chapters array.
        // Page-level fetches sometimes use a fields filter that omits it; the
        // offline player would then render no chapter ticks / list.
        let itemForDownload = item;
        if (!itemForDownload.Chapters && itemForDownload.Id) {
          try {
            const enriched = await getLibraryApi(api).getItem({
              itemId: itemForDownload.Id,
              userId: user.Id!,
            });
            if (enriched.data) {
              itemForDownload = enriched.data;
            }
          } catch (e) {
            console.warn(
              "[DownloadItem] failed to refresh item for Chapters, falling back to original",
              e,
            );
          }
        }

        const choice = {
          item: itemForDownload,
          batch: itemsNotDownloaded.length > 1,
          selected: selectedOptions,
          languages,
          settings,
        };
        const request = buildDownloadRequest({
          ...choice,
          api,
          userId: user.Id!,
          defaultBitrate,
        });
        const { audioIndex, subtitleIndex, pickedTracks } =
          downloadTracksFor(choice);

        // Awaited with Promise.all over a season: a throw would abort the batch.
        const downloadDetails = await getDownloadStreamUrl(request).catch(
          (error) => {
            logAndCaptureError("Getting download stream URL failed", error, {
              itemType: itemForDownload.Type,
            });
            return null;
          },
        );

        return {
          url: downloadDetails?.url,
          item: itemForDownload,
          mediaSource: downloadDetails?.mediaSource,
          audioIndex,
          subtitleIndex,
          pickedTracks: pickedTracks && { ...pickedTracks, at: askedAt },
        };
      });

      const downloadDetails = await Promise.all(downloadDetailsPromises);
      for (const {
        url,
        item,
        mediaSource,
        audioIndex,
        subtitleIndex,
        pickedTracks,
      } of downloadDetails) {
        if (!url) {
          Alert.alert(
            t("home.downloads.something_went_wrong"),
            t("home.downloads.could_not_get_stream_url_from_jellyfin"),
          );
          continue;
        }
        if (!mediaSource) {
          console.error(`Could not get download URL for ${item.Name}`);
          toast.error(
            t("home.downloads.toasts.could_not_get_download_url_for_item", {
              itemName: item.Name,
            }),
          );
          continue;
        }
        try {
          await startBackgroundDownload(
            url,
            item,
            mediaSource,
            selectedOptions?.bitrate || defaultBitrate,
            audioIndex,
            subtitleIndex,
            pickedTracks,
          );
        } catch (error) {
          // The user has been told already. The next item may well start.
          console.warn("[DownloadItem] a download did not start", error);
        }
      }
    },
    [
      api,
      user?.Id,
      itemsNotDownloaded,
      selectedOptions,
      languages,
      settings,
      defaultBitrate,
      startBackgroundDownload,
    ],
  );

  const acceptDownloadOptions = useCallback(async () => {
    if (userCanDownload === true) {
      if (itemsToDownload.some((i) => !i.Id)) {
        throw new Error("No item id");
      }

      closeModal();

      // Wait for modal dismiss animation to complete
      setTimeout(() => {
        initiateDownload(...itemsToDownload);
      }, 300);
    } else {
      toast.error(
        t("home.downloads.toasts.you_are_not_allowed_to_download_files"),
      );
    }
  }, [closeModal, initiateDownload, itemsToDownload, userCanDownload]);

  const renderBackdrop = useCallback(
    (props: BottomSheetBackdropProps) => (
      <BottomSheetBackdrop
        {...props}
        disappearsOnIndex={-1}
        appearsOnIndex={0}
      />
    ),
    [],
  );

  const renderButtonContent = () => {
    // For single item downloads, show progress if item is being processed
    // For multi-item downloads (season/series), show progress only if 2+ items are in progress or queued
    const shouldShowProgress = showsOneItem
      ? itemsProcesses.length > 0
      : itemsInProgressOrQueued > 1;

    if (processes.length > 0 && shouldShowProgress) {
      return progress === 0 ? (
        <Loader />
      ) : (
        <ProgressCircle
          size={PROGRESS_RING_SIZE}
          fill={progress}
          width={PROGRESS_RING_WIDTH}
          tintColor={Colors.primary}
          backgroundColor={Colors.white}
        />
      );
    }

    if (itemsQueued) {
      return <HeaderIcon name='queued' />;
    }

    if (allItemsDownloaded) {
      return <DownloadedIconComponent />;
    }

    return <MissingDownloadIconComponent />;
  };

  const onButtonPress = () => {
    // With a choice to make, one on its way must not keep the others away.
    const hasMoreToPick = !!choices && items.some(isLeft);
    if (hasMoreToPick) {
      handlePresentModalPress();
    } else if (itemsProcesses.length > 0) {
      navigateToDownloads();
    } else if (itemsQueued) {
      navigateToDownloads();
    } else if (allItemsDownloaded) {
      onDownloadedPress();
    } else {
      handlePresentModalPress();
    }
  };

  // One on the device, or on its way there, opens something else than the sheet.
  const waits =
    isPending &&
    !allItemsDownloaded &&
    !itemsQueued &&
    itemsProcesses.length === 0;

  return (
    <View {...props}>
      <RoundButton
        size={size}
        onPress={onButtonPress}
        disabled={waits}
        style={[buttonStyle, waits && PENDING_BUTTON]}
        accessibilityRole='button'
        accessibilityLabel={title}
      >
        {renderButtonContent()}
      </RoundButton>
      <BottomSheetModal
        ref={bottomSheetModalRef}
        enableDynamicSizing
        maxDynamicContentSize={windowHeight * SHEET_MAX_HEIGHT_RATIO}
        footerComponent={listsSeasons ? renderSeasonFooter : undefined}
        handleComponent={listsSeasons ? renderSeasonHeader : undefined}
        handleIndicatorStyle={styles.handle}
        backgroundStyle={{
          backgroundColor: Colors.surface,
        }}
        onChange={handleSheetChanges}
        onDismiss={handleSheetDismiss}
        backdropComponent={renderBackdrop}
        enablePanDownToClose
        enableDismissOnClose
        android_keyboardInputMode='adjustResize'
        keyboardBehavior='interactive'
        keyboardBlurBehavior='restore'
      >
        {listsSeasons ? (
          <DownloadSeasonList
            seasons={seasons}
            draftAtom={draftAtom}
            current={chosenSeasons[0]?.key}
            isDownloaded={isDownloaded}
            detailOf={seasonDetail}
            hasLeft={({ items }) => items.some(isLeft)}
          />
        ) : (
          // It stops short of the screen's height, which a phone held sideways
          // reaches: Download is then a scroll away instead of out of reach.
          <SheetScrollView>
            <View style={styles.sheet}>
              <View>
                <RowText accessibilityRole='header' style={styles.title}>
                  {t("item_card.download.download_button")}
                </RowText>
                <RowText numberOfLines={1} style={styles.subject}>
                  {subjectOf(sheetItems, { isPartOfSeries: !!choice, isBatch })}
                </RowText>
              </View>
              {shownChoices && choice && shownChoices.length > 1 && (
                <DownloadTabs
                  choices={shownChoices}
                  selected={choice.kind}
                  onSelect={selectChoice}
                  hasLeft={hasLeft}
                  isDownloaded={isDownloaded}
                />
              )}
              {choice?.kind === "season" && hasSeasons && (
                <SheetCard>
                  <SheetLinkRow
                    title={t("item_card.seasons")}
                    value={seasonsValue}
                    onPress={openSeasons}
                  />
                </SheetCard>
              )}
              <SheetCard>
                {itemsNotDownloaded.length === 1 && (
                  <MediaSourceSelector
                    item={optionsItem}
                    onChange={(val) =>
                      setSelectedOptions(
                        (prev) =>
                          prev && {
                            ...prev,
                            mediaSource: val,
                            ...tracksOnVersion(
                              optionsItem,
                              val,
                              settings,
                              picks,
                            ),
                          },
                      )
                    }
                    selected={selectedOptions?.mediaSource}
                  />
                )}
                <BitrateSelector
                  onChange={(bitrate) =>
                    setPickedBitrate({ bitrate, itemId: firstItemId })
                  }
                  selected={selectedOptions?.bitrate}
                  sizeOf={(bitrate) =>
                    sheetOpen
                      ? sizeLabel(weigh(itemsToDownload, bitrate))
                      : undefined
                  }
                  isOffered={({ value }) =>
                    !value ||
                    itemsToDownload.some((item) =>
                      exceedsBitrate(
                        versionToDownload(item, pickedSource),
                        value,
                      ),
                    )
                  }
                />
                {itemsNotDownloaded.length > 1 && (
                  <DownloadLanguagePickers
                    items={itemsToDownload}
                    allItems={items}
                    settings={settings}
                    picks={languages}
                    onChange={(picked) =>
                      setPickedLanguages({
                        languages: picked,
                        itemId: firstItemId,
                      })
                    }
                  />
                )}
                {itemsNotDownloaded.length === 1 &&
                  selectedOptions?.mediaSource && (
                    <>
                      <AudioTrackSelector
                        source={selectedOptions.mediaSource}
                        onChange={(val) => pickTrack("audio", val)}
                        selected={selectedOptions.audioIndex}
                      />
                      <SubtitleTrackSelector
                        source={selectedOptions.mediaSource}
                        onChange={(val) => pickTrack("subtitle", val)}
                        selected={selectedOptions.subtitleIndex}
                      />
                    </>
                  )}
                {isBatch && (
                  <SheetRow>
                    <SwitchRow
                      look={{
                        rowTestID: "download-unwatched-only-row",
                        testID: "download-unwatched-only",
                        title: t("item_card.download.download_unwatched_only"),
                        dimmed: false,
                        canOpen: true,
                      }}
                      value={downloadUnwatchedOnly}
                      onChange={setDownloadUnwatchedOnly}
                    />
                  </SheetRow>
                )}
              </SheetCard>

              <DownloadDecisionSummary
                decisions={decisions}
                isCapped={!!selectedOptions?.bitrate.value}
              />

              <View style={styles.confirm}>
                {free !== undefined && (
                  <RowText
                    style={[styles.space, isShortOfSpace && styles.warning]}
                  >
                    {isShortOfSpace
                      ? t("item_card.download.not_enough_space", {
                          needed: sizeLabel(sizeNeeded),
                          free: readableDownloadSize(free),
                        })
                      : t("item_card.download.free_space", {
                          size: readableDownloadSize(free),
                        })}
                  </RowText>
                )}
                <Button
                  onPress={acceptDownloadOptions}
                  color='purple'
                  textClassName='text-center'
                  disabled={itemsToDownload.length === 0 || isTooLarge}
                >
                  {downloadLabel()}
                </Button>
              </View>
            </View>
          </SheetScrollView>
        )}
      </BottomSheetModal>
    </View>
  );
};

export const DownloadItems = withClassName(BaseDownloadItems);

export const DownloadSingleItem: React.FC<{
  size?: "default" | "large";
  item: BaseItemDto;
}> = ({ item, size = "default" }) => {
  if (Platform.isTV) return;

  return (
    <DownloadItems
      size={size}
      title={
        item.Type === "Episode"
          ? t("item_card.download.download_episode")
          : t("item_card.download.download_movie")
      }
      items={[item]}
      MissingDownloadIconComponent={SingleItemDownloadIcon}
      DownloadedIconComponent={SingleItemDownloadedIcon}
    />
  );
};

const PageDownloadIcon = () => (
  <Ionicons name='download-outline' size={22} color={Colors.foreground} />
);
const PageDownloadedIcon = () => (
  <Ionicons name='checkmark-circle' size={24} color={Colors.accent} />
);

/** The round download button beside Play, for all of `items`. */
export const DownloadPageItems: React.FC<{
  items: BaseItemDto[];
  title: string;
  choices?: DownloadChoice[];
  isPending?: boolean;
}> = (props) =>
  Platform.isTV ? null : (
    <DownloadItems
      {...props}
      buttonStyle={PAGE_BUTTON}
      MissingDownloadIconComponent={PageDownloadIcon}
      DownloadedIconComponent={PageDownloadedIcon}
    />
  );

/** The round download button beside Play on the item page. */
export const DownloadPageItem: React.FC<{
  item: BaseItemDto;
  isPending?: boolean;
}> = ({ item, isPending }) => (
  <DownloadPageItems
    title={
      item.Type === "Episode"
        ? t("item_card.download.download_episode")
        : t("item_card.download.download_movie")
    }
    items={[item]}
    isPending={isPending}
  />
);

const styles = StyleSheet.create({
  handle: { backgroundColor: Colors.white },
  // Not NativeWind's gap, which is made of margins and takes those of a child.
  sheet: { gap: 14 },
  title: { fontSize: 24, fontWeight: "bold" },
  subject: { fontSize: 15, color: Colors.foregroundMuted, marginTop: 2 },
  confirm: { gap: 10 },
  space: { fontSize: 13, color: Colors.foregroundMuted, marginLeft: 2 },
  warning: { color: Colors.warningLight },
});
