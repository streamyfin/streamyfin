import { useCallback } from "react";
import useRouter from "@/hooks/useAppRouter";
import { userAtom } from "@/utils/atoms/api";
import {
  type TVOptionItem,
  tvOptionModalAtom,
} from "@/utils/atoms/tvOptionModal";
import { store } from "@/utils/store";
import { armPressedOpener } from "@/utils/tvModalOpener";

interface ShowOptionsParams<T> {
  title: string;
  options: TVOptionItem<T>[];
  onSelect: (value: T) => void;
  cardWidth?: number;
  cardHeight?: number;
  over?: string;
  deferApplyUntilDismissed?: boolean;
}

export const useTVOptionModal = () => {
  const router = useRouter();

  const showOptions = useCallback(
    <T>(params: ShowOptionsParams<T>) => {
      // Use store.set for synchronous update before navigation
      store.set(tvOptionModalAtom, {
        title: params.title,
        options: params.options,
        onSelect: params.onSelect,
        cardWidth: params.cardWidth,
        cardHeight: params.cardHeight,
        over: params.over,
        deferApplyUntilDismissed: params.deferApplyUntilDismissed,
      });
      armPressedOpener();
      router.push(
        store.get(userAtom)?.Id
          ? "/(auth)/tv-option-modal"
          : "/tv-login-option-modal",
      );
    },
    [router],
  );

  return { showOptions };
};
