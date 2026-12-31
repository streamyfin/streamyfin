import type { Jellyfin } from "@jellyfin/sdk";
import { getSessionApi } from "@jellyfin/sdk/lib/utils/api";
import axios from "axios";
import { SIGN_OUT_SESSION_END_TIMEOUT_MS } from "@/constants/Jellyfin";
import {
  getJellyfinHeaders,
  normalizeHttpBaseUrl,
} from "@/utils/customHeaders";
import { createApiWithCustomHeaders } from "@/utils/jellyfin/createApi";
import { writeErrorLog, writeInfoLog } from "@/utils/log";
import {
  getAccountCredential,
  getPreviousServers,
} from "@/utils/secureCredentials";

interface SessionToEnd {
  jellyfin: Jellyfin;
  /** The address the session runs on, which can be the local one. */
  serverUrl: string;
  token: string;
  userId?: string;
  /**
   * The server's proxy headers, read before they are deleted along with the
   * server: the request otherwise reads them as it goes out.
   */
  headers?: Record<string, string>;
}

// The session ends still on their way, and the account removals that lead to
// one, by address: a sign-in waits for those of its own server, the only
// sessions that server can end with them.
const ending = new Map<string, Promise<void>>();

/**
 * Every address of the server an address reaches: itself, and the address
 * and local address of each saved server it is one of. An end is filed under
 * all of them, so a sign-in finds it under any, even once the local address
 * is saved as a server of its own and listed first.
 */
function addressesOf(url: string): string[] {
  const address = keyOf(url);
  const addresses = new Set([address]);
  for (const server of getPreviousServers()) {
    const local = server.localNetworkConfig?.localUrl;
    const own = local
      ? [keyOf(server.address), keyOf(local)]
      : [keyOf(server.address)];
    if (own.includes(address)) for (const key of own) addresses.add(key);
  }
  return [...addresses];
}

// One spelling per address: parsing drops a default port and lowercases the
// host, so `https://media.example:443` is `https://media.example`.
function keyOf(url: string): string {
  const address = normalizeHttpBaseUrl(url);
  try {
    const parsed = new URL(address);
    return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
  } catch {
    return address;
  }
}

/**
 * Whether a saved account signs in again with this very token. One with no
 * protection or a PIN does; one with a password asks for it and gets a new
 * token. Looked up under every address the account is listed under: the
 * session can run on another one than it was saved on, the local one at home.
 */
async function savedAccountSignsInWith(
  userId: string,
  token: string,
): Promise<boolean> {
  for (const server of getPreviousServers()) {
    if (!server.accounts?.some((account) => account.userId === userId)) {
      continue;
    }
    const saved = await getAccountCredential(server.address, userId);
    if (saved?.token === token && saved.securityType !== "password") {
      return true;
    }
  }
  return false;
}

/**
 * Ends a session the app signed out of on the server as well, so its token
 * stops working there. Without it the token stays valid until an admin removes
 * the device, however long the app has forgotten it.
 *
 * A saved account that signs in again with this token keeps it: ending it
 * would make the account ask for its password the next time.
 *
 * Never throws: the sign-out has already happened on the device, and the
 * server being out of reach must not undo it. A token the server revoked
 * already counts as ended.
 */
export async function endSessionOnServer({
  jellyfin,
  serverUrl,
  token,
  userId,
  headers,
}: SessionToEnd): Promise<void> {
  try {
    if (userId && (await savedAccountSignsInWith(userId, token))) return;

    // An api of its own: the session's one answers a 401 by signing out the
    // session current by then, which can already be the next one.
    const api = createApiWithCustomHeaders(jellyfin, serverUrl, token);
    await getSessionApi(api).reportSessionEnded({
      timeout: SIGN_OUT_SESSION_END_TIMEOUT_MS,
      headers,
    });
    writeInfoLog("Ended the session on the server");
  } catch (error) {
    const status = axios.isAxiosError(error)
      ? error.response?.status
      : undefined;
    if (status === 401) {
      writeInfoLog("The session was already ended on the server");
      return;
    }
    // The status alone: an axios error carries the request, token included.
    const reason = status
      ? `HTTP ${status}`
      : axios.isAxiosError(error)
        ? (error.code ?? "no response")
        : error instanceof Error
          ? error.message
          : "unknown error";
    writeErrorLog(`Failed to end the session on the server: ${reason}`);
  }
}

/**
 * The server's proxy headers as they are now, or none when the keychain will
 * not hand one over: whatever files the end must still go through, and the
 * end then reads them as it goes out, inside its own catch.
 */
export function proxyHeadersNow(
  serverUrl: string,
): Record<string, string> | undefined {
  try {
    return getJellyfinHeaders(serverUrl);
  } catch {
    return undefined;
  }
}

/**
 * Ends the session once `after` settles, without holding up the sign-out.
 */
export function endSessionOnServerAfter(
  after: Promise<unknown>,
  session: SessionToEnd,
): void {
  // Read as it is filed: the server can be removed before the end goes, its
  // proxy headers with it, and a gateway in front of it refuses the end then.
  const headers = session.headers ?? proxyHeadersNow(session.serverUrl);
  const end = () => endSessionOnServer({ ...session, headers });
  holdSignInsUntil(after.then(end, end), session.serverUrl);
}

/**
 * Makes the sign-ins to this server wait for `work`, which must not reject: a
 * session end, or the removal of an account that files one.
 */
export function holdSignInsUntil(work: Promise<void>, serverUrl: string): void {
  const addresses = addressesOf(serverUrl);
  const settled = Promise.all([
    ...addresses.map((address) => ending.get(address)),
    work,
  ]).then(() => undefined);
  for (const address of addresses) ending.set(address, settled);
  void settled.then(() => {
    for (const address of addresses) {
      if (ending.get(address) === settled) ending.delete(address);
    }
  });
}

const pendingEnds = (serverUrl: string): Promise<void>[] =>
  addressesOf(serverUrl).flatMap((address) => {
    const end = ending.get(address);
    return end ? [end] : [];
  });

/**
 * Settles once the ends queued for this server so far have. For a hold of its
 * own on them: `sessionEndsSettled` would find that hold and wait for it.
 */
export const queuedSessionEnds = async (serverUrl: string): Promise<void> => {
  await Promise.all(pendingEnds(serverUrl));
};

/**
 * Settles once the session ends queued for this server have. The server ends
 * every session of the device when it ends one, so a sign-in, Quick Connect
 * included, waits for an end still on its way there, which would end the
 * session it opens as well.
 */
export async function sessionEndsSettled(serverUrl: string): Promise<void> {
  // Read again after each wait: an end filed meanwhile takes the place of the
  // one waited for, and would otherwise go out after the sign-in.
  for (;;) {
    const pending = pendingEnds(serverUrl);
    if (pending.length === 0) return;
    await Promise.all(pending);
  }
}
