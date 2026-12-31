/** The TV's account page: who is signed in where, the other accounts, the lock and the way out. */
import { useIsFocused } from "expo-router";
import { useAtomValue } from "jotai";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Alert,
  Platform,
  StyleSheet,
  TVFocusGuideView,
  type ViewInstance,
} from "react-native";
import { TVSheetTiming } from "@/constants/TVSheet";
import { useTVUserSwitchModal } from "@/hooks/useTVUserSwitchModal";
import { apiAtom, useJellyfin, userAtom } from "@/providers/JellyfinProvider";
import { tvUserSwitchModalAtom } from "@/utils/atoms/tvUserSwitchModal";
import { requestTVFocus } from "@/utils/requestTVFocus";
import {
  getPreviousServers,
  type SavedServerAccount,
} from "@/utils/secureCredentials";
import type { TVRowPlacement } from "./rows/settingRowProps";
import { TVActionRow } from "./rows/TVActionRow";
import { TVInfoRow } from "./rows/TVInfoRow";
import { TVSettingsPage } from "./TVSettingsPage";

const useSwitchOpen = () => useAtomValue(tvUserSwitchModalAtom) !== null;

/** Who is signed in, and where. The phone's token row stays there: a TV has nowhere to paste it. */
const UserInfo = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const user = useAtomValue(userAtom);
  const api = useAtomValue(apiAtom);
  return (
    <>
      <TVInfoRow
        id='user'
        title={t("home.settings.user_info.user")}
        value={user?.Name ?? "-"}
        about={about}
        preferred={preferred}
      />
      <TVInfoRow
        id='server'
        title={t("home.settings.user_info.server")}
        value={api?.basePath ?? "-"}
        about={about}
      />
    </>
  );
};

/**
 * The current server as saved on this TV, when another account can be picked on
 * it. The picker can forget one, as a refused sign-in does, and be closed before
 * it is gone: `readAgain` then.
 */
const useSwitchableServer = (userId: string | null | undefined) => {
  const address = useAtomValue(apiAtom)?.basePath;
  const [version, setVersion] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies(version): a new version reads the saved servers again
  const server = useMemo(() => {
    if (!address || !userId) return null;
    const server = getPreviousServers().find(
      (saved) => saved.address === address,
    );
    return server?.accounts.some((account) => account.userId !== userId)
      ? server
      : null;
  }, [address, userId, version]);
  return { server, readAgain: () => setVersion((read) => read + 1) };
};

const SwitchUser = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const { loginWithSavedCredential, loginWithPassword, removeSavedCredential } =
    useJellyfin();
  const { showUserSwitchModal } = useTVUserSwitchModal();
  const userId = useAtomValue(userAtom)?.Id;
  const { server, readAgain } = useSwitchableServer(userId);
  const switchOpen = useSwitchOpen();
  const isFocused = useIsFocused();
  const rowRef = useRef<ViewInstance>(null);
  const wasOpen = useRef(false);

  // Not armPressedOpener: Menu gives the page its focus back before the picker
  // clears its atom, so the request would reach a page that is still blocked.
  useEffect(() => {
    if (switchOpen) {
      wasOpen.current = true;
      return;
    }
    // A pick clears the atom before the route pops: wait for the page too.
    if (!wasOpen.current || !isFocused) return;
    const restore = () => {
      wasOpen.current = false;
      requestTVFocus(rowRef.current);
    };
    // Only Android TV drops a request made before the route has left.
    if (Platform.OS === "android") {
      const timer = setTimeout(restore, TVSheetTiming.focusReturnDelayMs);
      return () => clearTimeout(timer);
    }
    const frame = requestAnimationFrame(restore);
    return () => cancelAnimationFrame(frame);
  }, [switchOpen, isFocused]);

  const signIn = async (address: string, account: SavedServerAccount) => {
    try {
      await loginWithSavedCredential(address, account.userId);
    } catch (error) {
      readAgain();
      const expired = t("server.session_expired");
      const message = error instanceof Error ? error.message : expired;
      if (message.includes(expired)) {
        Alert.alert(expired, t("server.please_login_again"));
      } else {
        Alert.alert(t("login.connection_failed"), message);
      }
    }
  };

  const title = t("home.settings.switch_user.title");
  return (
    <TVActionRow
      id='switch-user'
      title={title}
      panel={{
        title,
        description: t("home.settings.switch_user.switch_user"),
        about,
      }}
      preferred={preferred}
      busy={switchOpen}
      closed={
        server
          ? undefined
          : {
              text: t("home.settings.switch_user.no_other_account"),
              locked: false,
            }
      }
      focusRef={rowRef}
      onPress={() => {
        if (!server || !userId) return;
        showUserSwitchModal(server, userId, {
          onAccountSelect: (account) => signIn(server.address, account),
          // Once submitted, the sign-in completes even when the user backs out
          // of the wait: they already confirmed the switch.
          onPasswordSubmit: (username, password) =>
            loginWithPassword(server.address, username, password),
          onAccountRemove: async (account) => {
            await removeSavedCredential(server.address, account.userId);
            readAgain();
          },
        });
      }}
    />
  );
};

const LogOut = ({ about, preferred }: TVRowPlacement) => {
  const { t } = useTranslation();
  const { logout } = useJellyfin();
  const title = t("home.settings.log_out_button");
  return (
    <TVActionRow
      id='log-out'
      title={title}
      panel={{ title, about }}
      preferred={preferred}
      onPress={() => logout()}
    />
  );
};

const ACCOUNT_PIECES = {
  "user-info": UserInfo,
  "switch-user": SwitchUser,
  "log-out": LogOut,
};

export const AccountTVPage = () => {
  const switchOpen = useSwitchOpen();
  return (
    <TVFocusGuideView
      testID='tv-account-guide'
      // tvOS keeps the native guide after focusable flips back. Without
      // autoFocus it stays nonselectable and blocks every row.
      autoFocus={Platform.OS === "ios"}
      focusable={!switchOpen}
      pointerEvents={switchOpen ? "none" : "auto"}
      style={styles.page}
    >
      <TVSettingsPage page='account' pieces={ACCOUNT_PIECES} />
    </TVFocusGuideView>
  );
};

const styles = StyleSheet.create({ page: { flex: 1 } });
