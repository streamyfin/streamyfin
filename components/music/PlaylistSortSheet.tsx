import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetBackdrop,
  type BottomSheetBackdropProps,
} from "@gorhom/bottom-sheet";
import React, { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, useWindowDimensions } from "react-native";
import { TouchableOpacity, View } from "react-native-css/components";
import { BottomSheetModal } from "@/components/common/BottomSheetModal";
import { SheetScrollView } from "@/components/common/SheetContent";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { SHEET_MAX_HEIGHT_RATIO } from "@/constants/Values";
import { useSheetOpenState } from "@/hooks/useSheetOpenState";
import {
  hasDirection,
  PLAYLIST_SORTS,
  type PlaylistSort,
  type PlaylistSortOption,
  playlistSortChoice,
} from "@/utils/music/playlistSort";

interface Props {
  open: boolean;
  setOpen: (open: boolean) => void;
  sort: PlaylistSort;
  onSortChange: (sort: PlaylistSort) => void;
}

export const PlaylistSortSheet: React.FC<Props> = ({
  open,
  setOpen,
  sort,
  onSortChange,
}) => {
  const bottomSheetModalRef = useRef<BottomSheetModal>(null);
  const { height: windowHeight } = useWindowDimensions();
  const { t } = useTranslation();

  const handleDismissed = useSheetOpenState(bottomSheetModalRef, open);

  const handleSheetChanges = useCallback(
    (index: number) => {
      if (index === -1) {
        setOpen(false);
      }
    },
    [setOpen],
  );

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

  const handleSortSelect = useCallback(
    (by: PlaylistSortOption) => {
      // Picked again, a sort turns around. A random one draws a new order.
      const order =
        by !== sort.by
          ? playlistSortChoice(by).order
          : sort.order === "Ascending"
            ? "Descending"
            : "Ascending";
      onSortChange({ by, order });
      setOpen(false);
    },
    [sort, onSortChange, setOpen],
  );

  return (
    <BottomSheetModal
      ref={bottomSheetModalRef}
      onDismiss={handleDismissed}
      enableDynamicSizing
      maxDynamicContentSize={windowHeight * SHEET_MAX_HEIGHT_RATIO}
      onChange={handleSheetChanges}
      backdropComponent={renderBackdrop}
      handleIndicatorStyle={{
        backgroundColor: "white",
      }}
      backgroundStyle={{
        backgroundColor: "#171717",
      }}
    >
      <SheetScrollView>
        <Text className='text-white text-lg font-semibold mb-4'>
          {t("music.sort.title")}
        </Text>
        <View className='flex-col rounded-xl overflow-hidden bg-neutral-800'>
          {PLAYLIST_SORTS.map((option, index) => {
            const isSelected = sort.by === option.key;
            const showsDirection = isSelected && hasDirection(option.key);
            return (
              <React.Fragment key={option.key}>
                {index > 0 && <View style={styles.separator} />}
                <TouchableOpacity
                  onPress={() => handleSortSelect(option.key)}
                  accessibilityRole='button'
                  // Android reads the value in place of the row's own text.
                  accessibilityLabel={t(option.label)}
                  accessibilityState={{ selected: isSelected }}
                  accessibilityValue={{
                    text: showsDirection
                      ? t(
                          sort.order === "Ascending"
                            ? "library.filters.asc"
                            : "library.filters.desc",
                        )
                      : "",
                  }}
                  className='flex-row items-center px-4 py-3.5'
                >
                  <Ionicons
                    name={option.icon}
                    size={22}
                    color={isSelected ? Colors.primaryLightRGB : "white"}
                  />
                  <Text
                    className={`ml-4 text-base flex-1 ${isSelected ? "text-purple-400 font-medium" : "text-white"}`}
                  >
                    {t(option.label)}
                  </Text>
                  {isSelected && (
                    <View className='flex-row items-center'>
                      {showsDirection && (
                        <Ionicons
                          name={
                            sort.order === "Ascending"
                              ? "arrow-up"
                              : "arrow-down"
                          }
                          size={18}
                          color={Colors.primaryLightRGB}
                        />
                      )}
                      <Ionicons
                        name='checkmark'
                        size={22}
                        color={Colors.primaryLightRGB}
                        style={{ marginLeft: 8 }}
                      />
                    </View>
                  )}
                </TouchableOpacity>
              </React.Fragment>
            );
          })}
        </View>
      </SheetScrollView>
    </BottomSheetModal>
  );
};

const styles = StyleSheet.create({
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: "#404040",
  },
});
