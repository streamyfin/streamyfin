import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { Text } from "@/components/common/Text";
import type { RowLook } from "@/components/settings/rows/look";
import { settingRowProps, type TVRowPlacement } from "./settingRowProps";
import { TVRow, type TVRowProps } from "./TVRow";

/** A setting with choices, one or several: a press opens their page. */
export const TVChoiceRow = ({
  look,
  valueLabel,
  onOpen,
  focusRef,
  ...placement
}: TVRowPlacement & {
  readonly look: RowLook;
  readonly valueLabel: string;
  /** Opens the page. */
  readonly onOpen: () => void;
  readonly focusRef?: TVRowProps["focusRef"];
}) => {
  const { t } = useTranslation();
  return (
    <TVRow
      {...settingRowProps(look, placement, t("home.settings.tv.hint_choose"))}
      focusRef={focusRef}
      value={valueLabel}
      accessibilityRole='button'
      accessory={(ink) => (
        <>
          <Text style={[{ flexShrink: 1, textAlign: "right" }, ink]}>
            {valueLabel}
          </Text>
          {look.canOpen ? (
            <Ionicons
              name='chevron-forward'
              size={ink.fontSize}
              color={ink.color}
            />
          ) : null}
        </>
      )}
      onPress={() => {
        if (look.canOpen) onOpen();
      }}
    />
  );
};
