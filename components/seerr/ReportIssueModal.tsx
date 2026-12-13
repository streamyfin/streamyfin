import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
  BottomSheetModal,
  BottomSheetTextInput,
} from "@gorhom/bottom-sheet";
import type { BottomSheetModalMethods } from "@gorhom/bottom-sheet/lib/typescript/types";
import {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { Keyboard, Platform, TouchableOpacity, View } from "react-native";
import { Button } from "@/components/Button";
import { SheetScrollView } from "@/components/common/SheetContent";
import { Text } from "@/components/common/Text";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { SheetColors } from "@/constants/Colors";
import { useSeerr } from "@/hooks/useSeerr";
import { writeErrorLog } from "@/utils/log";
import type { SeerrIssueSeason } from "@/utils/seerr/issues";
import { IssueType, IssueTypeName } from "@/utils/seerr/types";
import { createSubmission } from "@/utils/submission";

interface Props {
  mediaId: number;
  mediaType: "movie" | "tv";
  title: string;
  seasonNumber?: number;
  episodeNumber?: number;
  seasons?: SeerrIssueSeason[];
  onSubmitted?: () => void;
  onDismiss?: () => void;
}

const ISSUE_TYPE_ICONS: Record<IssueType, keyof typeof Ionicons.glyphMap> = {
  [IssueType.VIDEO]: "film-outline",
  [IssueType.AUDIO]: "volume-high-outline",
  [IssueType.SUBTITLES]: "text-outline",
  [IssueType.OTHER]: "help-circle-outline",
};

const ReportIssueModal = forwardRef<BottomSheetModalMethods, Props>(
  (
    {
      mediaId,
      mediaType,
      title,
      seasonNumber,
      episodeNumber,
      seasons = [],
      onSubmitted,
      onDismiss,
    },
    ref,
  ) => {
    const { seerrApi } = useSeerr();
    const { t } = useTranslation();
    const defaultSeason =
      seasonNumber ?? (seasons.length === 1 ? seasons[0].seasonNumber : 0);
    const [selectedIssueType, setSelectedIssueType] = useState<IssueType>();
    const [message, setMessage] = useState("");
    const [selectedSeason, setSelectedSeason] = useState(defaultSeason);
    const [selectedEpisode, setSelectedEpisode] = useState(episodeNumber ?? 0);
    const [seasonDropdownOpen, setSeasonDropdownOpen] = useState(false);
    const [episodeDropdownOpen, setEpisodeDropdownOpen] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string>();
    const submission = useRef(createSubmission()).current;

    useEffect(() => {
      setSelectedSeason(defaultSeason);
      setSelectedEpisode(episodeNumber ?? 0);
    }, [defaultSeason, episodeNumber]);

    // @gorhom/bottom-sheet can stay expanded after Android hides its keyboard.
    useEffect(() => {
      if (Platform.OS !== "android") return;
      const listener = Keyboard.addListener("keyboardDidHide", () => {
        (ref as React.RefObject<BottomSheetModalMethods>)?.current?.snapToIndex(
          0,
        );
      });
      return () => listener.remove();
    }, [ref]);

    const resetForm = useCallback(() => {
      setSelectedIssueType(undefined);
      setMessage("");
      setSelectedSeason(defaultSeason);
      setSelectedEpisode(episodeNumber ?? 0);
      setSubmitError(undefined);
    }, [defaultSeason, episodeNumber]);

    // Marks this presentation live again: the sheet stays mounted between
    // opens, and a submission from an earlier presentation must not clear or
    // close a draft the user reopened and is typing into.
    const handleShow = useCallback(() => {
      submission.show();
    }, [submission]);

    const handleDismiss = useCallback(() => {
      submission.dismiss();
      setSeasonDropdownOpen(false);
      setEpisodeDropdownOpen(false);
      resetForm();
      onDismiss?.();
    }, [onDismiss, resetForm, submission]);

    const handleSubmit = useCallback(async () => {
      const trimmedMessage = message.trim();
      if (!selectedIssueType || !trimmedMessage || !seerrApi) return;
      if (!submission.start()) return;

      setIsSubmitting(true);
      setSubmitError(undefined);
      try {
        await seerrApi.submitIssue(
          mediaId,
          selectedIssueType,
          trimmedMessage,
          mediaType === "tv" ? selectedSeason : undefined,
          mediaType === "tv" ? selectedEpisode : undefined,
        );
        // Only apply the result if this is still the presentation that sent
        // it — a dismissed-and-reopened sheet already holds a newer draft.
        if (submission.finish()) {
          resetForm();
          onSubmitted?.();
          (ref as React.RefObject<BottomSheetModalMethods>)?.current?.close();
        }
      } catch (error) {
        // The response interceptor already reports the failure with its
        // route; this only needs to surface it to the user.
        writeErrorLog("Seerr submitIssue failed", String(error));
        if (submission.finish()) {
          setSubmitError(t("seerr.submit_error"));
        }
      } finally {
        setIsSubmitting(false);
      }
    }, [
      mediaId,
      mediaType,
      message,
      onSubmitted,
      ref,
      resetForm,
      seerrApi,
      selectedEpisode,
      selectedIssueType,
      selectedSeason,
      submission,
      t,
    ]);

    const seasonOptions = useMemo(
      () => [
        {
          options: [
            {
              type: "radio" as const,
              label: t("seerr.all_seasons"),
              value: "0",
              selected: selectedSeason === 0,
              onPress: () => {
                setSelectedSeason(0);
                setSelectedEpisode(0);
              },
            },
            ...seasons.map((season) => ({
              type: "radio" as const,
              label: t("seerr.season_number", {
                season_number: season.seasonNumber,
              }),
              value: String(season.seasonNumber),
              selected: selectedSeason === season.seasonNumber,
              onPress: () => {
                setSelectedSeason(season.seasonNumber);
                setSelectedEpisode(0);
              },
            })),
          ],
        },
      ],
      [seasons, selectedSeason, t],
    );

    const episodeCount =
      seasons.find((season) => season.seasonNumber === selectedSeason)
        ?.episodeCount ?? Math.max(episodeNumber ?? 0, 0);
    const episodeOptions = useMemo(
      () => [
        {
          options: [
            {
              type: "radio" as const,
              label: t("seerr.all_episodes"),
              value: "0",
              selected: selectedEpisode === 0,
              onPress: () => setSelectedEpisode(0),
            },
            ...Array.from({ length: episodeCount }, (_, index) => {
              const value = index + 1;
              return {
                type: "radio" as const,
                label: t("seerr.episode_number", { episode_number: value }),
                value: String(value),
                selected: selectedEpisode === value,
                onPress: () => setSelectedEpisode(value),
              };
            }),
          ],
        },
      ],
      [episodeCount, selectedEpisode, t],
    );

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

    return (
      <BottomSheetModal
        ref={ref}
        enableDynamicSizing
        enableDismissOnClose
        onChange={(index) => {
          if (index >= 0) handleShow();
        }}
        onDismiss={handleDismiss}
        handleIndicatorStyle={{ backgroundColor: "white" }}
        backgroundStyle={{ backgroundColor: SheetColors.background }}
        backdropComponent={renderBackdrop}
        stackBehavior='push'
        android_keyboardInputMode='adjustResize'
        keyboardBehavior='fillParent'
        keyboardBlurBehavior='restore'
      >
        <SheetScrollView contentContainerStyle={{ gap: 16 }}>
          <View>
            <Text className='font-bold text-2xl text-neutral-100'>
              {t("seerr.report_issue_button")}
            </Text>
            <Text className='text-neutral-300' numberOfLines={1}>
              {title}
            </Text>
          </View>

          <View style={{ gap: 8 }}>
            <Text className='opacity-50 text-xs'>{t("seerr.issue_type")}</Text>
            <View className='flex-row flex-wrap' style={{ gap: 8 }}>
              {Object.entries(IssueTypeName).map(([key, label]) => {
                const issueType = Number(key) as IssueType;
                const selected = selectedIssueType === issueType;
                return (
                  <TouchableOpacity
                    key={key}
                    accessibilityRole='button'
                    accessibilityState={{ selected }}
                    onPress={() => setSelectedIssueType(issueType)}
                    className={`flex-row items-center px-3 py-2 rounded-lg border ${
                      selected
                        ? "bg-purple-600 border-purple-500"
                        : "bg-neutral-900 border-neutral-800"
                    }`}
                  >
                    <Ionicons
                      name={ISSUE_TYPE_ICONS[issueType]}
                      size={16}
                      color={selected ? "white" : "#9CA3AF"}
                      style={{ marginRight: 6 }}
                    />
                    <Text
                      className={selected ? "text-white" : "text-neutral-400"}
                    >
                      {label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>
          </View>

          <View style={{ gap: 8 }}>
            <Text className='opacity-50 text-xs'>{t("seerr.whats_wrong")}</Text>
            <View className='p-3 border border-neutral-800 rounded-xl bg-neutral-900'>
              <BottomSheetTextInput
                value={message}
                onChangeText={(value) => {
                  setMessage(value);
                  setSubmitError(undefined);
                }}
                multiline
                maxLength={254}
                autoCorrect={false}
                placeholder={t("seerr.issue_details")}
                placeholderTextColor='#9CA3AF'
                style={{ color: "white", minHeight: 80 }}
              />
            </View>
          </View>

          {mediaType === "tv" && (
            <View style={{ gap: 16 }}>
              <View style={{ gap: 8 }}>
                <Text className='opacity-50 text-xs'>
                  {t("seerr.affected_season")}
                </Text>
                {seasonNumber !== undefined ? (
                  <View className='bg-neutral-900 h-10 rounded-xl border-neutral-800 border px-3 py-2 opacity-50'>
                    <Text numberOfLines={1}>
                      {selectedSeason === 0
                        ? t("seerr.specials")
                        : t("seerr.season_number", {
                            season_number: selectedSeason,
                          })}
                    </Text>
                  </View>
                ) : (
                  <PlatformDropdown
                    groups={seasonOptions}
                    trigger={
                      <View className='bg-neutral-900 h-10 rounded-xl border-neutral-800 border px-3 py-2'>
                        <Text numberOfLines={1}>
                          {selectedSeason === 0
                            ? t("seerr.all_seasons")
                            : t("seerr.season_number", {
                                season_number: selectedSeason,
                              })}
                        </Text>
                      </View>
                    }
                    title={t("seerr.affected_season")}
                    open={seasonDropdownOpen}
                    onOpenChange={setSeasonDropdownOpen}
                  />
                )}
              </View>

              {(selectedSeason > 0 || episodeNumber !== undefined) && (
                <View style={{ gap: 8 }}>
                  <Text className='opacity-50 text-xs'>
                    {t("seerr.affected_episode")}
                  </Text>
                  {episodeNumber !== undefined ? (
                    <View className='bg-neutral-900 h-10 rounded-xl border-neutral-800 border px-3 py-2 opacity-50'>
                      <Text numberOfLines={1}>
                        {t("seerr.episode_number", {
                          episode_number: selectedEpisode,
                        })}
                      </Text>
                    </View>
                  ) : (
                    <PlatformDropdown
                      groups={episodeOptions}
                      trigger={
                        <View className='bg-neutral-900 h-10 rounded-xl border-neutral-800 border px-3 py-2'>
                          <Text numberOfLines={1}>
                            {selectedEpisode === 0
                              ? t("seerr.all_episodes")
                              : t("seerr.episode_number", {
                                  episode_number: selectedEpisode,
                                })}
                          </Text>
                        </View>
                      }
                      title={t("seerr.affected_episode")}
                      open={episodeDropdownOpen}
                      onOpenChange={setEpisodeDropdownOpen}
                    />
                  )}
                </View>
              )}
            </View>
          )}

          {submitError && (
            <Text className='text-red-400 text-xs'>{submitError}</Text>
          )}

          <View className='flex-row' style={{ gap: 12 }}>
            <Button
              className='flex-1'
              color='black'
              onPress={() =>
                (
                  ref as React.RefObject<BottomSheetModalMethods>
                )?.current?.close()
              }
            >
              {t("common.cancel")}
            </Button>
            <Button
              className='flex-1'
              color='purple'
              onPress={handleSubmit}
              disabled={!selectedIssueType || !message.trim() || isSubmitting}
              loading={isSubmitting}
            >
              {t("seerr.submit_button")}
            </Button>
          </View>
        </SheetScrollView>
      </BottomSheetModal>
    );
  },
);

ReportIssueModal.displayName = "ReportIssueModal";

export default ReportIssueModal;
