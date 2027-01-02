import { Ionicons } from "@expo/vector-icons";
import type {
  BaseItemDto,
  BaseItemKind,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi, getLiveTvApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { type TouchableOpacityProps, View } from "react-native";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { usePageDimensions } from "@/hooks/usePageDimensions";
import { useTabBarLibrarySheet } from "@/hooks/useTabBarLibrarySheet";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useSettings } from "@/utils/atoms/settings";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { libraryIcon } from "@/utils/library/libraryIcons";
import { TouchableItemRouter } from "../common/TouchableItemRouter";

interface Props extends TouchableOpacityProps {
  library: BaseItemDto;
  /** The card's width in the grid, in points. Left out, the card fills the page. */
  gridWidth?: number;
}

/** The card's height (`h-20`) on a phone, in points. */
const CARD_HEIGHT = 80;

/**
 * How many times wider than high a cover card may be. An upright phone stays
 * under it; past it the card grows, or the artwork is cut down to a strip.
 */
const COVER_MAX_RATIO = 5.5;

/** The thumbnail beside the title: the card less its `p-2`, at 2:1. */
const THUMBNAIL_BOX = { width: 128, height: 64 };

/** The shape of the library pictures Jellyfin makes. */
const GRID_ARTWORK_RATIO = 16 / 9;

export const LibraryItemCard: React.FC<Props> = ({
  library,
  gridWidth,
  ...props
}) => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { settings } = useSettings();
  const { width: windowWidth } = usePageDimensions();
  const isCover = settings?.libraryOptions?.imageStyle === "cover";
  const coverHeight = Math.max(
    CARD_HEIGHT,
    Math.round(windowWidth / COVER_MAX_RATIO),
  );

  const { t } = useTranslation();
  const showSheet = useTabBarLibrarySheet(library);

  const url = useMemo(() => {
    const box = gridWidth
      ? { width: gridWidth, height: gridWidth / GRID_ARTWORK_RATIO }
      : isCover
        ? { width: windowWidth, height: coverHeight }
        : THUMBNAIL_BOX;
    return getItemImageUrl(api, library, "primary", box);
  }, [api, library, gridWidth, isCover, windowWidth, coverHeight]);

  const itemType = useMemo(() => {
    let _itemType: BaseItemKind | undefined;

    if (library.CollectionType === "movies") {
      _itemType = "Movie";
    } else if (library.CollectionType === "tvshows") {
      _itemType = "Series";
    } else if (library.CollectionType === "boxsets") {
      _itemType = "BoxSet";
    } else if (library.CollectionType === "homevideos") {
      _itemType = "Video";
    } else if (library.CollectionType === "musicvideos") {
      _itemType = "MusicVideo";
    }

    return _itemType;
  }, [library.CollectionType]);

  const itemTypeName = useMemo(() => {
    let nameStr: string;

    if (library.CollectionType === "movies") {
      nameStr = t("library.item_types.movies");
    } else if (library.CollectionType === "tvshows") {
      nameStr = t("library.item_types.series");
    } else if (library.CollectionType === "boxsets") {
      nameStr = t("library.item_types.boxsets");
    } else if (library.CollectionType === "livetv") {
      nameStr = t("live_tv.tabs.channels");
    } else {
      nameStr = t("library.item_types.items");
    }

    return nameStr;
  }, [library.CollectionType, t]);

  const { data: itemsCount } = useQuery({
    queryKey: ["library-count", library.Id],
    queryFn: async () => {
      if (!api) return null;
      // Channels aren't children of the Live TV view, so getItems counts 0.
      // Jellyfin 12 treats limit 0 as no limit, so ask for one channel.
      if (library.CollectionType === "livetv") {
        const response = await getLiveTvApi(api).getLiveTvChannels({
          userId: user?.Id,
          limit: 1,
          addCurrentProgram: false,
        });
        return response.data.TotalRecordCount;
      }
      const response = await getLibraryApi(api).getItems({
        userId: user?.Id,
        parentId: library.Id,
        recursive: true,
        limit: 0,
        includeItemTypes: itemType ? [itemType] : undefined,
      });
      return response.data.TotalRecordCount;
    },
    // The card can mount before the api is restored.
    enabled: !!api,
  });

  if (settings?.libraryOptions?.display === "row") {
    return (
      <TouchableItemRouter
        item={library}
        onLongPress={showSheet}
        className='w-full px-4'
      >
        <View className='flex flex-row items-center w-full relative '>
          <Ionicons name={libraryIcon(library)} size={22} color={"#e5e5e5"} />
          <Text className='text-start px-4 text-neutral-200'>
            {library.Name}
          </Text>
          {settings?.libraryOptions?.showStats && (
            <Text className='font-bold text-xs text-neutral-500 text-start ml-auto'>
              {itemsCount} {itemTypeName}
            </Text>
          )}
        </View>
      </TouchableItemRouter>
    );
  }

  if (gridWidth) {
    const showTitles = settings?.libraryOptions?.showTitles;
    return (
      <TouchableItemRouter item={library} onLongPress={showSheet} {...props}>
        <View
          className={
            isCover ? undefined : "rounded-xl bg-surface px-2 pt-2 pb-2.5"
          }
        >
          <View
            style={{ aspectRatio: GRID_ARTWORK_RATIO }}
            className={`w-full items-center justify-center overflow-hidden bg-surface-raised ${
              isCover ? "rounded-xl" : "rounded-lg"
            }`}
          >
            {url ? (
              <Image
                source={{ uri: url }}
                style={{ width: "100%", height: "100%" }}
                cachePolicy='memory-disk'
                // With the titles off, nothing else names it to a screen reader.
                accessibilityLabel={
                  showTitles ? undefined : (library.Name ?? undefined)
                }
              />
            ) : (
              <>
                <Ionicons
                  name={libraryIcon(library)}
                  size={30}
                  color={Colors.foreground}
                />
                {/* Without artwork, the name is all that tells the card apart. */}
                {!showTitles && (
                  <Text
                    numberOfLines={1}
                    className='mt-1.5 px-2 font-bold text-foreground'
                  >
                    {library.Name}
                  </Text>
                )}
              </>
            )}
          </View>
          {showTitles && (
            <Text
              numberOfLines={1}
              className='mt-2 px-0.5 font-semibold text-foreground'
            >
              {library.Name}
            </Text>
          )}
          {settings?.libraryOptions?.showStats && (
            <Text
              numberOfLines={1}
              className={`px-0.5 text-xs font-semibold text-foreground-muted ${
                showTitles ? "mt-0.5" : "mt-1.5"
              }`}
            >
              {itemsCount} {itemTypeName}
            </Text>
          )}
        </View>
      </TouchableItemRouter>
    );
  }

  if (isCover) {
    return (
      <TouchableItemRouter
        item={library}
        onLongPress={showSheet}
        className='w-full'
      >
        <View
          testID='library-cover'
          style={{ height: coverHeight }}
          className='flex justify-center rounded-xl w-full relative border border-neutral-900'
        >
          <View
            style={{
              width: "100%",
              height: "100%",
              borderRadius: 8,
              position: "absolute",
              top: 0,
              left: 0,
              overflow: "hidden",
            }}
          >
            {url && (
              <Image
                source={{ uri: url }}
                style={{
                  width: "100%",
                  height: "100%",
                }}
                cachePolicy={"memory-disk"}
              />
            )}
            <View
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                bottom: 0,
                backgroundColor: "rgba(0, 0, 0, 0.3)", // Adjust the alpha value (0.3) to control darkness
              }}
            />
          </View>
          {/* Without artwork, the name is all that tells the card apart. */}
          {(settings?.libraryOptions?.showTitles || !url) && (
            <Text className='font-bold text-lg text-start px-4'>
              {library.Name}
            </Text>
          )}
          {settings?.libraryOptions?.showStats && (
            <Text className='font-bold text-xs  text-start px-4'>
              {itemsCount} {itemTypeName}
            </Text>
          )}
        </View>
      </TouchableItemRouter>
    );
  }

  return (
    <TouchableItemRouter item={library} onLongPress={showSheet} {...props}>
      <View className='flex flex-row items-center justify-between rounded-xl w-full relative border bg-neutral-900 border-neutral-900 h-20'>
        <View className='flex flex-col'>
          <Text className='font-bold text-lg text-start px-4'>
            {library.Name}
          </Text>
          {settings?.libraryOptions?.showStats && (
            <Text className='font-bold text-xs text-neutral-500 text-start px-4'>
              {itemsCount} {itemTypeName}
            </Text>
          )}
        </View>
        {url && (
          <View className='p-2'>
            <Image
              source={{ uri: url }}
              className='h-full aspect-[2/1] object-cover rounded-lg overflow-hidden'
            />
          </View>
        )}
      </View>
    </TouchableItemRouter>
  );
};
