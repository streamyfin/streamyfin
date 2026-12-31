import { useCallback } from "react";
import useRouter from "@/hooks/useAppRouter";
import { tvRequestModalAtom } from "@/utils/atoms/tvRequestModal";
import type { MediaRequestBody, MediaType } from "@/utils/seerr/types";
import { store } from "@/utils/store";
import { armPressedOpener } from "@/utils/tvModalOpener";

interface ShowRequestModalParams {
  requestBody: MediaRequestBody;
  title: string;
  id: number;
  mediaType: MediaType;
  isAnime: boolean;
  onRequested: () => void;
}

export const useTVRequestModal = () => {
  const router = useRouter();

  const showRequestModal = useCallback(
    (params: ShowRequestModalParams) => {
      store.set(tvRequestModalAtom, {
        requestBody: params.requestBody,
        title: params.title,
        id: params.id,
        mediaType: params.mediaType,
        isAnime: params.isAnime,
        onRequested: params.onRequested,
      });
      armPressedOpener();
      router.push("/(auth)/tv-request-modal");
    },
    [router],
  );

  return { showRequestModal };
};
