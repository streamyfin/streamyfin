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
import { type IssueScopeChoice, useIssueScope } from "@/hooks/useIssueScope";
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
}

const NO_SEASONS: SeerrIssueSeason[] = [];

const ISSUE_TYPE_ICONS: Record<IssueType, keyof typeof Ionicons.glyphMap> = {
  [IssueType.VIDEO]: "film-outline",
  [IssueType.AUDIO]: "volume-high-outline",
  [IssueType.SUBTITLES]: "text-outline",
  [IssueType.OTHER]: "help-circle-outline",
};

/** The season, or the episode: a menu when there is a choice, or told as it is. */
const ScopeField = ({
  title,
  label,
  choices,
  open,
  onOpenChange,
}: {
  title: string;
  label: string;
  choices: IssueScopeChoice[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) => {
  const hasChoice = choices.length > 1;
  const groups = useMemo(
    () => [
      {
        options: choices.map((choice) => ({
          type: "radio" as const,
          label: choice.label,
          value: String(choice.value),
          selected: choice.selected,
          onPress: choice.select,
        })),
      },
    ],
    [choices],
  );
  const field = (
    <View
      className={`bg-neutral-900 h-10 rounded-xl border-neutral-800 border px-3 py-2 ${
        hasChoice ? "" : "opacity-50"
      }`}
    >
      <Text numberOfLines={1}>{label}</Text>
    </View>
  );

  return (
    <View style={{ gap: 8 }}>
      <Text className='opacity-50 text-xs'>{title}</Text>
      {hasChoice ? (
        <PlatformDropdown
          groups={groups}
          trigger={field}
          title={title}
          open={open}
          onOpenChange={onOpenChange}
        />
      ) : (
        field
      )}
    </View>
  );
};

/** The phone's one form to report an issue, for the library's pages and Seerr's. */
const ReportIssueModal = forwardRef<BottomSheetModalMethods, Props>(
  (
    {
      mediaId,
      mediaType,
      title,
      seasonNumber,
      episodeNumber,
      seasons = NO_SEASONS,
    },
    ref,
  ) => {
    const { seerrApi } = useSeerr();
    const { t } = useTranslation();
    const scope = useIssueScope({ seasons, seasonNumber, episodeNumber });
    const { reset: resetScope } = scope;
    const [selectedIssueType, setSelectedIssueType] = useState<IssueType>();
    const [message, setMessage] = useState("");
    const [seasonDropdownOpen, setSeasonDropdownOpen] = useState(false);
    const [episodeDropdownOpen, setEpisodeDropdownOpen] = useState(false);
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [submitError, setSubmitError] = useState<string>();
    const submission = useRef(createSubmission()).current;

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
      resetScope();
      setSubmitError(undefined);
    }, [resetScope]);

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
    }, [resetForm, submission]);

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
          mediaType === "tv" ? scope.season : undefined,
          mediaType === "tv" ? scope.episode : undefined,
        );
        // Only apply the result if this is still the presentation that sent
        // it — a dismissed-and-reopened sheet already holds a newer draft.
        if (submission.finish()) {
          resetForm();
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
      ref,
      resetForm,
      scope.episode,
      scope.season,
      seerrApi,
      selectedIssueType,
      submission,
      t,
    ]);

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

    // iOS groups the sheet by default, hiding its controls from the accessibility tree.
    // https://reactnative.dev/docs/accessibility#accessible
    return (
      <BottomSheetModal
        ref={ref}
        accessible={Platform.OS === "ios" && !Platform.isTV ? false : undefined}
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
        <SheetScrollView
          contentContainerStyle={{ gap: 16 }}
          keyboardShouldPersistTaps='handled'
        >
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
                // Not controlled: the sheet's portal renders one pass late, and
                // a value from before the last key would be written back.
                // https://github.com/callstack/react-native-paper/issues/1668
                defaultValue={message}
                onChangeText={(value) => {
                  setMessage(value);
                  setSubmitError(undefined);
                }}
                multiline
                autoCorrect={false}
                placeholder={t("seerr.issue_details")}
                placeholderTextColor='#9CA3AF'
                style={{ color: "white", minHeight: 80 }}
              />
            </View>
          </View>

          {mediaType === "tv" && (
            <ScopeField
              title={t("seerr.affected_season")}
              label={scope.seasonLabel}
              choices={scope.seasonChoices}
              open={seasonDropdownOpen}
              onOpenChange={setSeasonDropdownOpen}
            />
          )}
          {mediaType === "tv" && scope.episodeLabel !== undefined && (
            <ScopeField
              title={t("seerr.affected_episode")}
              label={scope.episodeLabel}
              choices={scope.episodeChoices}
              open={episodeDropdownOpen}
              onOpenChange={setEpisodeDropdownOpen}
            />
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
