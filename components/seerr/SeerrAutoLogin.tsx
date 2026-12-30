import { useAtomValue } from "jotai";
import { useEffect, useRef, useState } from "react";
import { useHeldBackOrigin } from "@/hooks/useHeldBackHeaders";
import { SeerrApi, useSeerr } from "@/hooks/useSeerr";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import {
  effectiveSettingsAtom,
  settingsAtom,
  useSettings,
} from "@/utils/atoms/settings";
import { getIntegrationHeaders } from "@/utils/customHeaders";
import { writeInfoLog, writeToLog } from "@/utils/log";
import { storage } from "@/utils/mmkv";
import { deleteSeerrPassword, getSeerrPassword } from "@/utils/seerrPassword";
import { signInWithQuickConnect } from "@/utils/seerrQuickConnect";
import {
  handOverSeerrSession,
  seerrSignInsAtLoginAtom,
} from "@/utils/seerrSignInAtLogin";
import { sameServerAddress } from "@/utils/serverUrl/sameAddress";
import { store } from "@/utils/store";

/**
 * Signs in to Seerr on launch using the stored Jellyfin password.
 *
 * Only runs when the Streamyfin Jellyfin plugin supplies the Seerr server
 * URL. In that setup the server is chosen by the admin and every user signs in
 * to Seerr with their Jellyfin account anyway, so re-entering the password
 * whenever the cookie session lapses is pure friction. Users who typed their own
 * URL are left alone: nothing is stored and nothing is attempted for them.
 *
 * Renders nothing; it exists purely for the effect.
 */
export const SeerrAutoLogin: React.FC = () => {
  const { settings, pluginSettings } = useSettings();
  // Null until storage loads: `settings` holds the defaults until then, and
  // they would sign in a user who turned this off.
  const settingsLoaded = useAtomValue(settingsAtom) !== null;
  const user = useAtomValue(userAtom);
  const api = useAtomValue(apiAtom);
  const { seerrUser, setSeerrUser } = useSeerr();

  // One attempt per app run. A failed sign-in must not become a retry loop
  // against the user's server. One cut because its account left never got its
  // answer: it is given back to that account, and to no other.
  const attempt = useRef<{
    userId: string;
    state: "running" | "spent" | "cut";
    /** Its headers were held back from the address. */
    withoutHeaders: boolean;
    /** They are held back from a session opened since. */
    sessionWithoutHeaders?: boolean;
  } | null>(null);

  // Counts the attempts that ended without the headers: they can have been
  // agreed to meanwhile, and the end of an attempt changes nothing else.
  const [endedWithoutHeaders, setEndedWithoutHeaders] = useState(0);

  const serverUrl = settings?.seerrServerUrl;
  // The user's own Seerr gets neither the password kept for the plugin's nor
  // the approval of a Quick Connect code, which opens a Jellyfin session.
  const onPluginSeerr = sameServerAddress(
    serverUrl,
    pluginSettings?.seerrServerUrl?.value,
  );
  const enabled = settings?.autoLoginSeerr !== false;
  // With an API key configured, the passwordless sign-in in JellyfinProvider
  // owns this setup — no password is stored and none should be replayed.
  const apiKey = settings?.seerrApiKey;
  const username = user?.Name;
  const userId = user?.Id;
  const heldBack = useHeldBackOrigin("seerr");
  // A password sign-in in progress signs this user in to Seerr itself.
  const signingIn = useAtomValue(seerrSignInsAtLoginAtom);

  // biome-ignore lint/correctness/useExhaustiveDependencies(endedWithoutHeaders): an attempt that ended without the headers is looked at again
  useEffect(() => {
    const last = attempt.current;
    // Seen here as well as when it ends: its account can be back before that.
    if (last?.state === "running" && last.userId !== userId) last.state = "cut";
    // The plugin moved Seerr: the session is refused there without them. One
    // that ends before they go was signed out of by the user.
    if (last && heldBack) last.sessionWithoutHeaders = !!seerrUser;
    // Refused without its headers, for all this knows: once they go, it is
    // worth another try.
    const headersGoNow =
      last?.state === "spent" &&
      (last.withoutHeaders || last.sessionWithoutHeaders) &&
      !heldBack;
    if (last && last.userId !== userId) return;
    if (last && last.state !== "cut" && !headersGoNow) return;
    if (!settingsLoaded) return;
    // Plugin-provided URL only — see the note above.
    if (!enabled || apiKey || !onPluginSeerr) return;
    if (!serverUrl || !username || !userId) return;
    // Not spent while that sign-in runs: once it is over, a session it opened
    // stops this below, and one it could not open leaves this its turn.
    if (signingIn.has(userId)) return;
    // Waiting for the session api rather than spending the one attempt without
    // it: Quick Connect needs it, and a user who signed in to Jellyfin with
    // Quick Connect or OIDC has no stored password to fall back to, so a run
    // started too early would give up for good on the launch that needed it.
    if (!api) return;
    // Already signed in (session restored from storage) — nothing to do.
    if (seerrUser) {
      // It outlived them: its end later is the user's own sign-out.
      if (last) {
        last.withoutHeaders = false;
        last.sessionWithoutHeaders = false;
      }
      return;
    }

    const jellyfinUrl = storage.getString("serverUrl");
    if (!jellyfinUrl) return;

    const current: NonNullable<typeof attempt.current> = {
      userId,
      state: "running",
      withoutHeaders: heldBack !== null,
    };
    attempt.current = current;
    // Nor for a Seerr the plugin has replaced since: the number it knows the
    // user by is somebody else's on the next one.
    const stillCurrent = () =>
      store.get(userAtom)?.Id === userId &&
      sameServerAddress(
        store.get(effectiveSettingsAtom).seerrServerUrl,
        serverUrl,
      );

    (async () => {
      try {
        // Same headers as every other Seerr call: without them the
        // sign-in fails behind an auth gateway (custom-header setups).
        // No test() first: it toasts on every failure path, and this runs
        // unprompted at launch — login() failing into the catch below is
        // the silent behavior we want.
        const seerr = new SeerrApi(
          serverUrl,
          getIntegrationHeaders("seerr", serverUrl),
          undefined,
          stillCurrent,
        );
        const handOver = { stillCurrent, signedIn: setSeerrUser };

        // Quick Connect first, even with no stored password: an OIDC or Quick
        // Connect login to Jellyfin never had one, and this is the launch path
        // that signs those users in to Seerr. When there is a stored password,
        // it goes once Quick Connect works — nothing else would remove it,
        // since a password that still works never looks like a problem.
        const quickConnected = await signInWithQuickConnect(
          seerr,
          api,
          stillCurrent,
        );
        if (quickConnected) {
          if (!handOverSeerrSession(quickConnected, handOver)) return;
          // Before the wait below: it signed in, whoever leaves during it.
          current.state = "spent";
          await deleteSeerrPassword(jellyfinUrl, userId).catch((e) =>
            writeToLog(
              "WARN",
              `Could not drop the stored Seerr password: ${e}`,
            ),
          );
          writeInfoLog("Seerr signed in with Quick Connect");
          return;
        }

        // Password replay only when Quick Connect did not sign in.
        const password = await getSeerrPassword(jellyfinUrl, userId);
        if (!password) return;
        // Nor the password for an account that has since been left: it is
        // the previous user's, and would sign the next one in as them.
        if (!stillCurrent()) return;

        if (
          handOverSeerrSession(await seerr.login(username, password), handOver)
        ) {
          writeInfoLog("Seerr auto-login succeeded");
        }
      } catch (e) {
        // Silent on purpose: this runs unprompted at launch, so a failure
        // belongs in the log rather than as a toast over the home screen.
        // WARN keeps it out of Sentry too — server-side failures are already
        // captured once by the SeerrApi response interceptor.
        writeToLog(
          "WARN",
          `Seerr auto-login failed: ${e instanceof Error ? e.message : e}`,
        );
      } finally {
        if (current.state === "running") {
          current.state = stillCurrent() ? "spent" : "cut";
        }
        // Cut by a move of Seerr, the new one is still to be asked.
        if (current.withoutHeaders || current.state === "cut") {
          setEndedWithoutHeaders((count) => count + 1);
        }
      }
    })();
  }, [
    api,
    settingsLoaded,
    enabled,
    apiKey,
    onPluginSeerr,
    serverUrl,
    username,
    userId,
    seerrUser,
    setSeerrUser,
    signingIn,
    heldBack,
    endedWithoutHeaders,
  ]);

  return null;
};

export default SeerrAutoLogin;
