import { useCallback } from "react";
import useRouter from "@/hooks/useAppRouter";
import {
  type TVUserSwitchModalState,
  tvUserSwitchModalAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import type { SavedServer } from "@/utils/secureCredentials";
import { store } from "@/utils/store";
import { armPressedOpener } from "@/utils/tvModalOpener";

type UseTVUserSwitchModalOptions = Pick<
  NonNullable<TVUserSwitchModalState>,
  "onAccountSelect" | "onPasswordSubmit"
>;

export function useTVUserSwitchModal() {
  const router = useRouter();

  const showUserSwitchModal = useCallback(
    (
      server: SavedServer,
      currentUserId: string,
      options: UseTVUserSwitchModalOptions,
    ) => {
      // Need at least 2 accounts (current + at least one other)
      if (server.accounts.length < 2) {
        return;
      }

      store.set(tvUserSwitchModalAtom, {
        serverUrl: server.address,
        serverName: server.name || server.address,
        accounts: server.accounts,
        currentUserId,
        ...options,
      });
      armPressedOpener();
      router.push("/(auth)/tv-user-switch-modal");
    },
    [router],
  );

  return { showUserSwitchModal };
}
