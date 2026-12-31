import { useAtomValue } from "jotai";
import { TVPasswordEntryModal } from "@/components/login/TVPasswordEntryModal";
import { TVPINEntryModal } from "@/components/login/TVPINEntryModal";
import {
  tvUserSwitchEntryAtom,
  tvUserSwitchModalAtom,
} from "@/utils/atoms/tvUserSwitchModal";
import { stripLegacyRoutePrefix } from "@/utils/serverUrl/legacyRoutePrefix";
import { store } from "@/utils/store";
import { whileRemovingAccount } from "@/utils/tvAccountRemoval";

interface Props {
  onBack: () => void;
  /** Drawn over the cards, not in their place. */
  over?: boolean;
}

/**
 * The PIN or password step of the user switch sheet. What is typed stays in
 * here: it reaches neither the atoms nor a route.
 */
// Covered by hooks/useTVUserSwitchModal.test.tsx and useTVUserSwitchEntry.test.tsx.
export const TVUserSwitchEntry: React.FC<Props> = ({ onBack, over }) => {
  const sheet = useAtomValue(tvUserSwitchModalAtom);
  const entry = useAtomValue(tvUserSwitchEntryAtom);

  if (!sheet || !entry) return null;
  const { account, submission, onDone } = entry;

  // The step is already closing: the cards drop the account once it is gone.
  const forgetAccount = async () => {
    try {
      await whileRemovingAccount(sheet.serverUrl, account.userId, () =>
        sheet.onAccountRemove(account),
      );
    } catch {
      // Still saved, so its card stays.
      return;
    }
    // The sheet can have been closed and opened again meanwhile: the card goes
    // from the new one too, unless it is for another server. The server can
    // have moved to its root address in between.
    const server = stripLegacyRoutePrefix(sheet.serverUrl);
    store.set(tvUserSwitchModalAtom, (open) =>
      open && stripLegacyRoutePrefix(open.serverUrl) === server
        ? {
            ...open,
            accounts: open.accounts.filter(
              ({ userId }) => userId !== account.userId,
            ),
          }
        : open,
    );
  };

  if (account.securityType === "pin") {
    return (
      <TVPINEntryModal
        visible
        asStep
        serverUrl={sheet.serverUrl}
        userId={account.userId}
        username={account.username}
        onClose={onBack}
        onSuccess={() => {
          if (submission.dismiss()) onDone(account);
        }}
        onForgotPIN={forgetAccount}
      />
    );
  }

  return (
    <TVPasswordEntryModal
      visible
      over={over}
      username={account.username}
      onClose={onBack}
      onSubmit={async (password) => {
        if (!submission.start()) return;
        try {
          await sheet.onPasswordSubmit(account.username, password);
        } finally {
          submission.finish();
        }
        if (submission.dismiss()) onDone();
      }}
    />
  );
};
