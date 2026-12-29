import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useSegments } from "expo-router";
import { type PropsWithChildren, useCallback } from "react";
import { TouchableOpacity, type TouchableOpacityProps } from "react-native";
import useRouter from "@/hooks/useAppRouter";
import { useItemActionSheet } from "@/hooks/useItemActionSheet";
import {
  getItemNavigation,
  isAudiobookLibrary,
  itemRouter,
} from "@/utils/itemNavigation";
import { withClassName } from "@/utils/withClassName";

interface Props extends TouchableOpacityProps {
  item: BaseItemDto;
}

export { getItemNavigation, itemRouter };

const BaseTouchableItemRouter: React.FC<PropsWithChildren<Props>> = ({
  item,
  children,
  ...props
}) => {
  const segments = useSegments();
  const router = useRouter();
  const showActionSheet = useItemActionSheet(item);

  const from = (segments as string[])[2] || "(home)";

  const handlePress = useCallback(() => {
    // Force music libraries to navigate via the explicit string route.
    // This avoids losing the dynamic [libraryId] param when going through a nested navigator.
    if (
      ("CollectionType" in item && item.CollectionType === "music") ||
      isAudiobookLibrary(item)
    ) {
      router.push(itemRouter(item, from) as any);
      return;
    }

    const navigation = getItemNavigation(item, from);
    router.push(navigation as any);
  }, [from, item, router]);

  if (
    from === "(home)" ||
    from === "(search)" ||
    from === "(libraries)" ||
    from === "(more)" ||
    from === "(pinned)" ||
    from === "(tv-favorites)" ||
    from === "(tv-watchlists)"
  )
    return (
      <TouchableOpacity
        onLongPress={showActionSheet}
        onPress={handlePress}
        {...props}
      >
        {children}
      </TouchableOpacity>
    );

  return null;
};

export const TouchableItemRouter = withClassName(BaseTouchableItemRouter);
