import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, TouchableOpacity, type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import { plainText, tc } from "@/utils/textTools";
import { withClassName } from "@/utils/withClassName";

interface Props extends ViewProps {
  text?: string | null;
  characterLimit?: number;
}

const TVOverviewText:
  | typeof import("./tv/TVOverviewText").TVOverviewText
  | null = Platform.isTV ? require("./tv/TVOverviewText").TVOverviewText : null;

const BaseOverviewText: React.FC<Props> = ({
  text: description,
  characterLimit,
  ...props
}) => {
  const text = description ? plainText(description) : "";
  if (!text) return null;

  // Not keyed by text: a refreshed overview would replace the button that waits
  // for the focus while the dialog is open.
  if (TVOverviewText) return <TVOverviewText text={text} {...props} />;

  return (
    <MobileOverviewText
      text={text}
      characterLimit={characterLimit}
      {...props}
    />
  );
};

export const OverviewText = withClassName(BaseOverviewText);

const MobileOverviewText: React.FC<Props> = ({
  text,
  characterLimit = 100,
  ...props
}) => {
  const [limit, setLimit] = useState(characterLimit);
  const { t } = useTranslation();

  if (!text) return null;

  return (
    <View className='flex flex-col' {...props}>
      <Text className='text-lg font-bold mb-2'>{t("item_card.overview")}</Text>
      <TouchableOpacity
        onPress={() =>
          setLimit((prev) =>
            prev === characterLimit ? text.length : characterLimit,
          )
        }
      >
        <View>
          <Text>{tc(text, limit)}</Text>
          {text.length > characterLimit && (
            <Text className='text-purple-400 mt-1'>
              {limit === characterLimit
                ? t("item_card.show_more")
                : t("item_card.show_less")}
            </Text>
          )}
        </View>
      </TouchableOpacity>
    </View>
  );
};
