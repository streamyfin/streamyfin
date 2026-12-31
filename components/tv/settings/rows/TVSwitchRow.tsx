import { useTranslation } from "react-i18next";
import type { RowLook } from "@/components/settings/rows/look";
import { settingRowProps, type TVRowPlacement } from "./settingRowProps";
import { TVRow, type TVRowProps } from "./TVRow";

/** An on/off setting, its state in a word. A press turns it over. */
export const TVSwitchRow = ({
  look,
  value,
  onChange,
  focusRef,
  ...placement
}: TVRowPlacement &
  Pick<TVRowProps, "focusRef"> & {
    readonly look: RowLook;
    readonly value: boolean;
    readonly onChange: (next: boolean) => void;
  }) => {
  const { t } = useTranslation();
  return (
    <TVRow
      {...settingRowProps(
        look,
        placement,
        value
          ? t("home.settings.tv.hint_turn_off")
          : t("home.settings.tv.hint_turn_on"),
      )}
      value={
        value
          ? t("home.settings.buffer.cache_yes")
          : t("home.settings.buffer.cache_no")
      }
      focusRef={focusRef}
      accessibilityRole='switch'
      accessibilityState={{ checked: value }}
      onPress={() => {
        if (look.canOpen) onChange(!value);
      }}
    />
  );
};
