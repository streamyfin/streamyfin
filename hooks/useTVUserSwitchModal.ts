import { useCallback } from "react";
import useRouter from "@/hooks/useAppRouter";
import {
  type TVUserSwitchModalState,
  tvUserSwitchModalAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import type { SavedServer } from "@/utils/secureCredentials";
import { store } from "@/utils/store";

type UseTVUserSwitchModalOptions = Pick<
  NonNullable<TVUserSwitchModalState>,
  "onAccountSelect" | "onPasswordSubmit" | "onAccountRemove"
>;

export function useTVUserSwitchModal() {
  const router = useRouter();

  const showUserSwitchModal = useCallback(
    (
      server: SavedServer,
      currentUserId: string,
      options: UseTVUserSwitchModalOptions,
    ) => {
      // The account in use is not always saved: one other account is enough.
      if (server.accounts.every(({ userId }) => userId === currentUserId)) {
        return;
      }

      store.set(tvUserSwitchModalAtom, {
        serverUrl: server.address,
        serverName: server.name || server.address,
        accounts: server.accounts,
        currentUserId,
        ...options,
      });
      router.push("/(auth)/tv-user-switch-modal");
    },
    [router],
  );

  return { showUserSwitchModal };
}
