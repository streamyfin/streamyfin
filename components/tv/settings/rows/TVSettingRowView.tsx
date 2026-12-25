import { useSetAtom } from "jotai";
import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import type { RowLook } from "@/components/settings/rows/look";
import {
  labelOf,
  type OptionSources,
} from "@/components/settings/rows/options";
import {
  choicesOf,
  isSecret,
  lookOf,
} from "@/components/settings/rows/rowParts";
import useRouter from "@/hooks/useAppRouter";
import { type SettingRowEnv, useSettingRow } from "@/hooks/useSettingRow";
import { tvSettingChoiceAtom } from "@/utils/atoms/tvSettingChoice";
import { TV_SETTING_CHOICE_ROUTE } from "@/utils/settings/routes";
import type { SettingControl, SettingKey } from "@/utils/settings/types";
import { armPressedOpener } from "@/utils/tvModalOpener";
import type { TVRowPlacement } from "./settingRowProps";
import { TVChoiceRow } from "./TVChoiceRow";
import { TVNumberRow } from "./TVNumberRow";
import { TVSwitchRow } from "./TVSwitchRow";
import { TVTextRow, type TVTextRowProps } from "./TVTextRow";

/**
 * The TV's row of one setting, drawn for its control from the row model, as
 * the phone's SettingRowView is.
 */
export const TVSettingRowView = ({
  settingKey,
  env,
  sources,
  place,
  textRow: TextRow = TVTextRow,
  ...placement
}: TVRowPlacement & {
  readonly settingKey: SettingKey;
  readonly env: SettingRowEnv;
  readonly sources?: OptionSources;
  /** Where its page is, for the page of its choices. */
  readonly place: string;
  /** The row a text is typed in, when its page writes it its own way. */
  readonly textRow?: ComponentType<TVTextRowProps>;
}) => {
  const row = useSettingRow(settingKey, env);
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const setChoice = useSetAtom(tvSettingChoiceAtom);
  if (!row.visible) return null;

  const rowLook = lookOf(row, t);
  const control = row.control as SettingControl<unknown>;
  const closed = (text: string): RowLook => ({
    ...rowLook,
    notice: { text, locked: false },
    dimmed: true,
    canOpen: false,
  });
  const look = rowLook.notice
    ? rowLook
    : row.disabled
      ? // Greyed with no reason from the model: its choices are on their way.
        closed(t("home.settings.tv.waiting"))
      : control.kind === "multiselect" &&
          "source" in control &&
          control.source === "libraries" &&
          sources?.libraries?.length === 0
        ? // Their page would open with nothing to take the focus.
          closed(t("library.no_libraries_found"))
        : rowLook;
  const set = row.set as (value: unknown) => void;
  const words = { t, language: i18n.language, sources };
  const value = row.appliedValue;
  const openChoices = () => {
    setChoice({ settingKey, env, sources, place });
    armPressedOpener();
    router.push(TV_SETTING_CHOICE_ROUTE);
  };

  switch (control.kind) {
    case "switch":
      return (
        <TVSwitchRow
          {...placement}
          look={look}
          value={value === true}
          onChange={set}
        />
      );
    case "select":
    case "multiselect":
      return (
        <TVChoiceRow
          {...placement}
          look={look}
          valueLabel={labelOf(control, value, words, choicesOf(row, words))}
          onOpen={openChoices}
        />
      );
    case "stepper":
      return (
        <TVNumberRow
          {...placement}
          look={look}
          control={control}
          value={typeof value === "number" ? value : undefined}
          valueLabel={labelOf(control, value, words)}
          onChange={set}
          onOpen={openChoices}
        />
      );
    case "text":
      return (
        <TextRow
          {...placement}
          look={look}
          value={typeof value === "string" ? value : undefined}
          secret={isSecret(settingKey)}
          placeholder={
            control.placeholderKey ? t(control.placeholderKey) : undefined
          }
          onChange={set}
        />
      );
    case "custom":
      throw new Error(
        `${settingKey} is drawn by hand (${control.component}): no TV page draws it yet.`,
      );
  }
};
