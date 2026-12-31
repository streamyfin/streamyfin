import {
  LANDSCAPE_HEADER_HEIGHT,
  LOW_PAGE_HEIGHT,
  TINTED_HEADER_HEIGHT,
  TINTED_HEADER_MAX_HEIGHT_RATIO,
  TINTED_HEADER_WIDTH_RATIO,
} from "@/constants/TintedPage";
import { usePageDimensions } from "@/hooks/usePageDimensions";

/** How high the picture is on the page of a movie, an episode or a series. */
export const useTintedHeaderHeight = (): number => {
  const { width, height } = usePageDimensions();
  if (height < LOW_PAGE_HEIGHT) return LANDSCAPE_HEADER_HEIGHT;
  return Math.round(
    Math.max(
      TINTED_HEADER_HEIGHT,
      Math.min(
        width * TINTED_HEADER_WIDTH_RATIO,
        height * TINTED_HEADER_MAX_HEIGHT_RATIO,
      ),
    ),
  );
};
