import { useTranslation } from "react-i18next";
import { type SettingRowEnv, useSettingRow } from "@/hooks/useSettingRow";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import type { SettingControl, SettingKey } from "@/utils/settings/types";
import type { RowLook } from "./look";
import { MultiSelectRow } from "./MultiSelectRow";
import { labelOf, type OptionSources, optionsOf } from "./options";
import { SelectRow } from "./SelectRow";
import { StepperRow } from "./StepperRow";
import { SwitchRow } from "./SwitchRow";
import { TextRow } from "./TextRow";

const isSecret = (key: SettingKey): boolean => {
  const entry = SETTINGS_REGISTRY[key];
  return !isInternal(entry) && entry.secret === true;
};

/**
 * The row of one setting, drawn for its control from what the row model says:
 * its title, its value, why it is greyed, whether it opens. Nothing for a row
 * the model hides.
 */
export const SettingRowView = ({
  settingKey,
  env,
  sources,
}: {
  readonly settingKey: SettingKey;
  readonly env: SettingRowEnv;
  /** The choices of the selects that name a source, built by the page. */
  readonly sources?: OptionSources;
}) => {
  const row = useSettingRow(settingKey, env);
  const { t, i18n } = useTranslation();
  if (!row.visible) return null;

  const look: RowLook = {
    rowTestID: `setting-row-${settingKey}`,
    testID: `setting-${settingKey}`,
    title: t(row.titleKey),
    description: row.descriptionKey ? t(row.descriptionKey) : undefined,
    notice: row.disabledReason
      ? { text: t(row.disabledReason), locked: row.locked }
      : undefined,
    dimmed: row.disabled,
    canOpen: row.canOpen,
  };
  const control = row.control as SettingControl<unknown>;
  const set = row.set as (value: unknown) => void;
  const words = { t, language: i18n.language, sources };

  switch (control.kind) {
    case "switch":
      return (
        <SwitchRow look={look} value={row.value === true} onChange={set} />
      );
    case "select":
      return (
        <SelectRow
          look={look}
          options={optionsOf(control, words)}
          value={row.value}
          valueLabel={labelOf(control, row.value, words)}
          onSelect={set}
        />
      );
    case "multiselect":
      return (
        <MultiSelectRow
          look={look}
          options={optionsOf(control, words)}
          value={Array.isArray(row.value) ? row.value : []}
          valueLabel={labelOf(control, row.value, words)}
          onChange={set}
        />
      );
    case "stepper":
      return (
        <StepperRow
          look={look}
          value={typeof row.value === "number" ? row.value : undefined}
          valueLabel={labelOf(control, row.value, words)}
          min={control.min}
          max={control.max}
          step={control.step}
          onChange={set}
        />
      );
    case "text":
      return (
        <TextRow
          look={look}
          value={typeof row.value === "string" ? row.value : undefined}
          secret={isSecret(settingKey)}
          placeholder={
            control.placeholderKey ? t(control.placeholderKey) : undefined
          }
          onChange={set}
        />
      );
    case "custom":
      throw new Error(
        `${settingKey} is drawn by hand (${control.component}): its page gives it in its pieces.`,
      );
  }
};
