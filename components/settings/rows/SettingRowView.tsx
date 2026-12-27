import type { ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { type SettingRowEnv, useSettingRow } from "@/hooks/useSettingRow";
import type { SettingControl, SettingKey } from "@/utils/settings/types";
import { MultiSelectRow } from "./MultiSelectRow";
import { labelOf, type OptionSources, optionsOf } from "./options";
import { choicesOf, isSecret, lookOf } from "./rowParts";
import { SelectRow } from "./SelectRow";
import { StepperRow } from "./StepperRow";
import { SwitchRow } from "./SwitchRow";
import { TextRow, type TextRowProps } from "./TextRow";

/**
 * The row of one setting, drawn for its control from what the row model says:
 * its title, its value, why it is greyed, whether it opens. Nothing for a row
 * the model hides.
 */
export const SettingRowView = ({
  settingKey,
  env,
  sources,
  textField: TextField = TextRow,
}: {
  readonly settingKey: SettingKey;
  readonly env: SettingRowEnv;
  /** The choices of the selects that name a source, built by the page. */
  readonly sources?: OptionSources;
  /** The field a text row types in, when its page writes it its own way. */
  readonly textField?: ComponentType<TextRowProps>;
}) => {
  const row = useSettingRow(settingKey, env);
  const { t, i18n } = useTranslation();
  if (!row.visible) return null;

  const look = lookOf(row, t);
  const control = row.control as SettingControl<unknown>;
  const set = row.set as (value: unknown) => void;
  const words = { t, language: i18n.language, sources };
  const value = row.appliedValue;

  switch (control.kind) {
    case "switch":
      return <SwitchRow look={look} value={value === true} onChange={set} />;
    case "select": {
      const options = choicesOf(row, words);
      return (
        <SelectRow
          look={look}
          options={options}
          closedChoices={row.closedChoices}
          value={value}
          valueLabel={labelOf(control, value, words, options)}
          onSelect={set}
        />
      );
    }
    case "multiselect":
      return (
        <MultiSelectRow
          look={look}
          options={optionsOf(control, words)}
          value={Array.isArray(value) ? value : []}
          valueLabel={labelOf(control, value, words)}
          onChange={set}
        />
      );
    case "stepper":
      return (
        <StepperRow
          look={look}
          value={typeof value === "number" ? value : undefined}
          valueLabel={labelOf(control, value, words)}
          min={control.min}
          max={control.max}
          step={control.step}
          onChange={set}
        />
      );
    case "text":
      return (
        <TextField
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
        `${settingKey} is drawn by hand (${control.component}): its page gives it in its pieces.`,
      );
  }
};
