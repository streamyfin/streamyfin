import { Ionicons } from "@expo/vector-icons";
import { getLocales } from "expo-localization";
import { useAtomValue } from "jotai";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { FlatList } from "react-native";
import {
  labelOf,
  type ResolvedOption,
  sameChoice,
  toggled,
} from "@/components/settings/rows/options";
import { choicesOf, lookOf } from "@/components/settings/rows/rowParts";
import useRouter from "@/hooks/useAppRouter";
import { useSettingRow } from "@/hooks/useSettingRow";
import {
  type TVSettingChoice,
  tvSettingChoiceAtom,
} from "@/utils/atoms/tvSettingChoice";
import { stepValues } from "@/utils/settings/steps";
import type { SettingControl } from "@/utils/settings/types";
import { store } from "@/utils/store";
import { createSubmission } from "@/utils/submission";
import { TVGroupHeader, TVPageTitle } from "./rows/TVGroupHeader";
import { TVRow } from "./rows/TVRow";
import { suggestedLanguages } from "./suggestedLanguages";
import { type TVPanelContent, TVSettingsSplit } from "./TVSettingsPanel";
import { useTVRowsList } from "./useTVRowsList";

/** Rows drawn below the one in use at first: about a screen of them. */
const ROWS_PER_SCREEN = 15;

type Line =
  | { readonly id: string; readonly header: string }
  | { readonly id: string; readonly option: ResolvedOption };

/**
 * The choices of one setting, on a page of their own: the one in use is
 * checked and has the focus. Choosing one sets it and goes back to its row;
 * where several hold at once, the page stays open.
 */
export const TVSettingChoicePage = () => {
  const choice = useAtomValue(tvSettingChoiceAtom);
  useEffect(
    () => () => {
      // Lets go of its page's writer and choices.
      store.set(tvSettingChoiceAtom, null);
    },
    [],
  );
  return choice ? <Choices choice={choice} /> : null;
};

const Choices = ({ choice }: { readonly choice: TVSettingChoice }) => {
  const { settingKey, env, sources, place } = choice;
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const row = useSettingRow(settingKey, env);
  const rowsList = useTVRowsList();
  // Android TV can deliver one press twice, and a second back would close the
  // page under this one (utils/submission.ts).
  const submission = useRef(createSubmission()).current;
  useEffect(() => {
    submission.show();
    return () => {
      submission.dismiss();
    };
  }, [submission]);

  const control = row.control as SettingControl<unknown>;
  const value: unknown = row.appliedValue;
  const set = row.set as (value: unknown) => void;
  // The list keeps the order it opened with: it still shows as the page goes.
  const opened: unknown = useRef(value).current;
  const words = { t, language: i18n.language, sources };
  const options: ResolvedOption[] =
    control.kind === "stepper"
      ? stepValues(
          control,
          typeof opened === "number" ? opened : undefined,
        ).map((number) => ({
          value: number,
          label: labelOf(control, number, words),
        }))
      : choicesOf(row, words);
  const several =
    control.kind === "multiselect"
      ? Array.isArray(value)
        ? (value as readonly unknown[])
        : []
      : null;
  // Nothing stored reads as the choice that means none, as the row says.
  const choiceOf = (stored: unknown): unknown =>
    stored === undefined || stored === null
      ? options.find((option) => (option.value ?? null) === null)?.value
      : stored;
  const suggestions =
    control.kind === "select" &&
    "source" in control &&
    control.source === "cultures"
      ? suggestedLanguages(options, choiceOf(opened), [
          ...getLocales().map(({ languageTag }) => languageTag),
          i18n.language,
        ])
      : [];
  const holds = (option: ResolvedOption) =>
    several
      ? several.some((chosen) => sameChoice(chosen, option.value))
      : sameChoice(option.value, choiceOf(value));
  const linesOf = (list: readonly ResolvedOption[], part: string): Line[] =>
    list.map((option, index) => ({ id: `${part}-${index}`, option }));
  const lines: Line[] = suggestions.length
    ? [
        { id: "suggestions", header: t("music.tabs.suggestions") },
        ...linesOf(suggestions, "suggestion"),
        { id: "all", header: t("home.settings.tv.all_languages") },
        ...linesOf(options, "option"),
      ]
    : linesOf(options, "option");

  // The row that asks for the focus stays the one the page opened on: checking
  // another one must not move it.
  const inUse = lines.findIndex(
    (line) => "option" in line && holds(line.option),
  );
  const opensOn = useRef(
    Math.max(
      inUse,
      lines.findIndex((line) => "option" in line),
    ),
  ).current;

  // The row takes the focus as it mounts, before the list can follow it: one
  // under the edge of the screen would hold it out of sight.
  const list = useRef<FlatList<Line>>(null);
  const showRowInUse = () =>
    list.current?.scrollToIndex({
      index: opensOn,
      viewPosition: 0.5,
      animated: false,
    });
  const isShown = useRef(false);

  const look = lookOf(row, t);
  const panel: TVPanelContent = {
    title: look.title,
    description: look.description,
    notice: look.notice,
  };

  const choose = (option: ResolvedOption) => {
    // A lock can land while the page is open: the panel then says why.
    if (!row.canOpen || row.closedChoices.includes(option.value)) return;
    if (several) {
      set(toggled(several, option.value));
      return;
    }
    if (!submission.dismiss()) return;
    // Before going back: the row renders with its new value while the page
    // still covers it, and the focus lands on it settled.
    set(option.value);
    router.back();
  };

  return (
    <TVSettingsSplit place={place} initial={panel}>
      <FlatList
        {...rowsList}
        ref={list}
        data={lines}
        keyExtractor={(line) => line.id}
        extraData={value}
        removeClippedSubviews={false}
        initialNumToRender={opensOn + ROWS_PER_SCREEN}
        onContentSizeChange={() => {
          if (isShown.current) return;
          isShown.current = true;
          if (opensOn > 0) showRowInUse();
        }}
        // The rows tell their size right after the list tells its own.
        onScrollToIndexFailed={() => requestAnimationFrame(showRowInUse)}
        ListHeaderComponent={<TVPageTitle text={look.title} />}
        renderItem={({ item, index }) => {
          if ("header" in item) return <TVGroupHeader text={item.header} />;
          const { option } = item;
          const chosen = holds(option);
          return (
            <TVRow
              testID={`choice-${option.label}`}
              title={option.label}
              panel={panel}
              dimmed={look.dimmed || row.closedChoices.includes(option.value)}
              preferred={index === opensOn}
              accessibilityRole={several ? "checkbox" : "radio"}
              accessibilityState={{ selected: chosen, checked: chosen }}
              accessory={(ink) =>
                chosen ? (
                  <Ionicons
                    name='checkmark'
                    size={ink.fontSize}
                    color={ink.color}
                  />
                ) : null
              }
              onPress={() => choose(option)}
            />
          );
        }}
      />
    </TVSettingsSplit>
  );
};
