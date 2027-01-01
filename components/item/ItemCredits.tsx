import type { BaseItemPerson } from "@jellyfin/sdk/lib/generated-client/models";
import type React from "react";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { type ViewProps } from "react-native";
import { View } from "react-native-css/components";
import { Text } from "@/components/common/Text";
import useRouter from "@/hooks/useAppRouter";
import { useCreditLines } from "@/hooks/useCastCrew";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { withClassName } from "@/utils/withClassName";

// Wide enough for the English labels, so the names of every line start at the
// same column.
const LABEL_MIN_WIDTH = 96;

interface Props extends ViewProps {
  people?: BaseItemPerson[] | null;
}

/** Labelled credits lines (directors, writers, ...), each name a link. */
const BaseItemCredits: React.FC<Props> = ({ people, ...props }) => {
  const { t } = useTranslation();
  const router = useRouter();
  const isOffline = useOfflineMode();
  const lines = useCreditLines(people);

  if (lines.length === 0) return null;

  return (
    <View {...props}>
      {lines.map((line) => (
        <View key={line.kind} className='flex flex-row mb-1'>
          {/* A minimum, not a width: the lines align in English, and a
              longer translated label pushes its names over instead of
              breaking mid-word. */}
          <Text
            className='text-neutral-400 mr-2'
            style={{ minWidth: LABEL_MIN_WIDTH }}
          >
            {t(`item_card.credits.${line.kind}`, {
              count: line.people.length,
            })}
          </Text>
          <Text className='flex-1'>
            {line.people.map(({ id, name }, index) => (
              <Fragment key={id ?? name}>
                {index > 0 && ", "}
                {/* The person page is loaded from the server: offline, a
                    link would open onto an error. */}
                {id && !isOffline ? (
                  <Text
                    accessibilityRole='link'
                    className='text-purple-400'
                    onPress={() =>
                      router.push({
                        pathname: "/persons/[personId]",
                        params: { personId: id },
                      })
                    }
                  >
                    {name}
                  </Text>
                ) : (
                  name
                )}
              </Fragment>
            ))}
          </Text>
        </View>
      ))}
    </View>
  );
};

export const ItemCredits = withClassName(BaseItemCredits);
