import { Ionicons } from "@expo/vector-icons";
import { getLiveTvApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import React, { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, TouchableOpacity, View } from "react-native";
import { ItemImage } from "@/components/common/ItemImage";
import { Text } from "@/components/common/Text";
import { HourHeader } from "@/components/livetv/HourHeader";
import { LiveTVGuideRow } from "@/components/livetv/LiveTVGuideRow";
import { LIVE_TV_GUIDE_CHANNEL_COLUMN_WIDTH } from "@/constants/LiveTVGuide";
import { useLiveTvTabsList } from "@/hooks/useLiveTvTabsList";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";

const HOUR_HEIGHT = 30;
const ITEMS_PER_PAGE = 20;

const MemoizedLiveTVGuideRow = React.memo(LiveTVGuideRow);

// Covered by components/livetv/liveTvGuidePage.test.tsx and
// components/livetv/liveTvGuidePage.layout.test.tsx.
export default function LiveTvGuidePage() {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const insets = useSafeAreaInsets();
  const tabs = useLiveTvTabsList();
  const [date, _setDate] = useState<Date>(new Date());
  // The header and every channel row count from the start of this hour.
  const guideStart = useMemo(() => {
    const start = new Date(date);
    start.setMinutes(0, 0, 0);
    return start.getTime();
  }, [date]);
  const [currentPage, setCurrentPage] = useState(1);

  const { data: channels } = useQuery({
    queryKey: ["livetv", "channels", currentPage],
    queryFn: async () => {
      if (!api) return null;
      const res = await getLiveTvApi(api).getLiveTvChannels({
        startIndex: (currentPage - 1) * ITEMS_PER_PAGE,
        limit: ITEMS_PER_PAGE,
        enableFavoriteSorting: true,
        userId: user?.Id,
        addCurrentProgram: false,
        enableUserData: false,
        enableImageTypes: ["Primary"],
      });
      return res.data;
    },
    // The page can mount before the api is restored.
    enabled: !!api,
  });

  const { data: programs } = useQuery({
    queryKey: ["livetv", "programs", date, currentPage],
    queryFn: async () => {
      if (!api) return null;
      const startOfDay = new Date(date);
      startOfDay.setHours(0, 0, 0, 0);
      const endOfDay = new Date(date);
      endOfDay.setHours(23, 59, 59, 999);

      const now = new Date();
      const isToday = startOfDay.toDateString() === now.toDateString();

      const res = await getLiveTvApi(api).getPrograms({
        getProgramsDto: {
          MaxStartDate: endOfDay.toISOString(),
          MinEndDate: isToday ? now.toISOString() : startOfDay.toISOString(),
          ChannelIds: channels?.Items?.map((c) => c.Id).filter(
            Boolean,
          ) as string[],
          ImageTypeLimit: 1,
          EnableImages: false,
          SortBy: ["StartDate"],
          EnableTotalRecordCount: false,
          EnableUserData: false,
        },
      });
      return res.data;
    },
    // The channels can come back from the persisted cache before the api does.
    enabled: !!api && !!channels,
  });

  const { width: windowWidth } = usePageDimensions();
  const guideViewportWidth =
    windowWidth -
    insets.left -
    insets.right -
    LIVE_TV_GUIDE_CHANNEL_COLUMN_WIDTH;

  const [scrollX, setScrollX] = useState(0);

  const handleNextPage = useCallback(() => {
    setCurrentPage((prev) => prev + 1);
  }, []);

  const handlePrevPage = useCallback(() => {
    setCurrentPage((prev) => Math.max(1, prev - 1));
  }, []);

  return (
    <ScrollView
      nestedScrollEnabled
      contentInsetAdjustmentBehavior='automatic'
      onScroll={tabs.onScroll}
      key={"home"}
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingTop: tabs.inset,
        paddingBottom: 16,
      }}
    >
      <PageButtons
        currentPage={currentPage}
        onPrevPage={handlePrevPage}
        onNextPage={handleNextPage}
        isNextDisabled={
          !channels || (channels?.Items?.length || 0) < ITEMS_PER_PAGE
        }
      />

      <View className='flex flex-row'>
        <View
          style={{ width: LIVE_TV_GUIDE_CHANNEL_COLUMN_WIDTH }}
          className='flex flex-col'
        >
          <View
            style={{
              height: HOUR_HEIGHT,
            }}
            className='bg-neutral-800'
          />
          {channels?.Items?.map((c, i) => (
            <View className='h-16 w-16 mr-4 rounded-lg overflow-hidden' key={i}>
              <ItemImage
                style={{
                  width: "100%",
                  height: "100%",
                }}
                contentFit='contain'
                item={c}
                width={64}
                height={64}
              />
            </View>
          ))}
        </View>
        <ScrollView
          style={{
            width: guideViewportWidth,
          }}
          horizontal
          scrollEnabled
          onScroll={(e) => {
            setScrollX(e.nativeEvent.contentOffset.x);
          }}
        >
          <View className='flex flex-col'>
            <HourHeader height={HOUR_HEIGHT} startTime={guideStart} />
            {channels?.Items?.map((c, _i) => (
              <MemoizedLiveTVGuideRow
                channel={c}
                programs={programs?.Items}
                startTime={guideStart}
                key={c.Id}
                scrollX={scrollX}
              />
            ))}
          </View>
        </ScrollView>
      </View>
    </ScrollView>
  );
}

interface PageButtonsProps {
  currentPage: number;
  onPrevPage: () => void;
  onNextPage: () => void;
  isNextDisabled: boolean;
}

const PageButtons: React.FC<PageButtonsProps> = ({
  currentPage,
  onPrevPage,
  onNextPage,
  isNextDisabled,
}) => {
  const { t } = useTranslation();
  return (
    <View className='flex flex-row justify-between items-center bg-neutral-800 w-full px-4 py-2'>
      <TouchableOpacity
        onPress={onPrevPage}
        disabled={currentPage === 1}
        className='flex flex-row items-center'
      >
        <Ionicons
          name='chevron-back'
          size={24}
          color={currentPage === 1 ? "gray" : "white"}
        />
        <Text
          className={`ml-1 ${
            currentPage === 1 ? "text-gray-500" : "text-white"
          }`}
        >
          {t("live_tv.previous")}
        </Text>
      </TouchableOpacity>
      <Text className='text-white'>
        {t("live_tv.page", { page: currentPage })}
      </Text>
      <TouchableOpacity
        onPress={onNextPage}
        disabled={isNextDisabled}
        className='flex flex-row items-center'
      >
        <Text
          className={`mr-1 ${isNextDisabled ? "text-gray-500" : "text-white"}`}
        >
          {t("live_tv.next")}
        </Text>
        <Ionicons
          name='chevron-forward'
          size={24}
          color={isNextDisabled ? "gray" : "white"}
        />
      </TouchableOpacity>
    </View>
  );
};
