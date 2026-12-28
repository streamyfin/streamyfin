import React from "react";
import { useTranslation } from "react-i18next";
import {
  ScrollView,
  TVFocusGuideView,
  View,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { useScaledTVSizes } from "@/constants/TVSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import type { CastCrewPerson } from "@/hooks/useCastCrew";
import { TVActorCard } from "./TVActorCard";

export interface TVCastSectionProps {
  cast: CastCrewPerson[];
  onActorPress: (personId: string) => void;
  /** Setter function for the first actor card ref (for focus guide) */
  firstActorRefSetter?: (ref: ViewInstance | null) => void;
  /** Ref to focus guide destination for upward navigation */
  upwardFocusDestination?: ViewInstance | null;
  /** Custom horizontal padding (overrides default 80) */
  horizontalPadding?: number;
}

export const TVCastSection: React.FC<TVCastSectionProps> = React.memo(
  ({
    cast,
    onActorPress,
    firstActorRefSetter,
    upwardFocusDestination,
    horizontalPadding = 80,
  }) => {
    const typography = useScaledTVTypography();
    const sizes = useScaledTVSizes();
    const { t } = useTranslation();

    if (cast.length === 0) {
      return null;
    }

    return (
      <View style={{ marginBottom: 40 }}>
        <Text
          style={{
            fontSize: typography.heading,
            fontWeight: "600",
            color: Colors.foreground,
            marginBottom: 24,
          }}
        >
          {t("item_card.cast")}
        </Text>
        {/* Focus guide to direct upward navigation from cast back to options */}
        {upwardFocusDestination && (
          <TVFocusGuideView
            destinations={[upwardFocusDestination]}
            style={{ height: 1, width: "100%" }}
          />
        )}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ marginHorizontal: -horizontalPadding, overflow: "visible" }}
          contentContainerStyle={{
            paddingHorizontal: horizontalPadding,
            paddingVertical: 16,
            gap: sizes.gaps.item,
          }}
        >
          {cast.map((person, index) => (
            <TVActorCard
              key={person.Id}
              ref={index === 0 ? firstActorRefSetter : undefined}
              person={person}
              onPress={() => onActorPress(person.Id)}
            />
          ))}
        </ScrollView>
      </View>
    );
  },
);
