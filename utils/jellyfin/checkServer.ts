import type { PublicSystemInfo } from "@jellyfin/sdk/lib/generated-client";
import escapeRegExp from "lodash/escapeRegExp";
import { JELLYFIN_PRODUCT_NAME } from "@/constants/Jellyfin";
import { REDACTED_PLACEHOLDER } from "@/constants/Privacy";
import { REDACTED_SERVER } from "@/constants/Sentry";
import {
  type CustomHeader,
  hasHeaders,
  normalizeCustomHeaders,
  refusedHeaderName,
} from "@/utils/customHeaders";
import { writeInfoLog, writeToLog } from "@/utils/log";
import {
  getServerCustomHeaders,
  updateServerCustomHeaders,
} from "@/utils/secureCredentials";
import { stripLegacyRoutePrefix } from "@/utils/serverUrl/legacyRoutePrefix";
import { fetchProbe } from "@/utils/serverUrl/probes/fetchProbe";
import { redirectedAddress } from "@/utils/serverUrl/redirectedAddress";

/** Thrown when the server answered but is older than Streamyfin supports. */
export class ServerTooOldError extends Error {
  constructor() {
    super("Server too old");
    this.name = "ServerTooOldError";
  }
}

/**
 * Thrown when https answered, but not as a usable Jellyfin server, and http was
 * left out because the custom headers would have crossed it in clear text. An
 * https server that is failing does not count: that one is out of reach.
 */
export class HttpNotTriedError extends Error {
  constructor() {
    super("https answered, http not tried");
    this.name = "HttpNotTriedError";
  }
}

/**
 * Thrown when a custom header holds a character no request can carry: at once
 * when it was just typed, and for a saved one when the server could not be used
 * without it. A gateway that wants it refuses the app, and nothing else would
 * say why.
 */
export class HeaderNotSentError extends Error {
  constructor(readonly header: string) {
    super("a custom header was not sent");
    this.name = "HeaderNotSentError";
  }
}

/**
 * Thrown when no Jellyfin server answered and a redirect had led to another
 * one, which the custom headers do not follow to.
 */
export class RedirectedElsewhereError extends Error {
  /** What to enter to reach the server the redirect led to. */
  readonly address: string;

  constructor(address: string) {
    super("Redirected to another server");
    this.name = "RedirectedElsewhereError";
    this.address = address;
  }
}

const INFO_PATH = "/System/Info/Public";

export interface CheckedServer {
  /** The URL that answered, including the protocol that worked. */
  url: string;
  name: string;
  /** The server's own id, which stays the same whatever address reaches it. */
  id?: string;
  /** The root answered in place of the address as typed, under /emby or
   * /mediabrowser. It can be another server. */
  isRoot?: boolean;
  /** The answer came through a redirect, which may have gone over http. */
  redirected?: boolean;
}

interface CheckOptions {
  /** Asked before the headers are saved: a check its caller has dropped saves
   * nothing and resolves to undefined. */
  isWanted?: () => boolean;
  /** Tries an address under /emby or /mediabrowser before its root. */
  typedFirst?: boolean;
}

/** LAN probes either answer near-instantly or never; don't let one candidate
 * hang the whole check. */
export const PROBE_TIMEOUT_MS = 10_000;

/** Streamyfin needs 10.10 or newer. Anything unparseable is given the benefit
 * of the doubt — a server that answers but reports an odd version string must
 * not be locked out. */
function isSupportedVersion(version?: string | null): boolean {
  const [major, minor] = (version ?? "").split(".").map(Number);
  if (!Number.isFinite(major) || !Number.isFinite(minor)) return true;
  return major > 10 || (major === 10 && minor >= 10);
}

/** Whether two spellings (case, default port) are the same address. */
const isSameUrl = (a: string, b: string): boolean => {
  if (a === b) return true;
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
};

const errorText = (error: unknown): string =>
  error instanceof Error ? `${error.name}: ${error.message}` : String(error);

/**
 * An address as the log gets it: everything between the scheme and the last @
 * is credentials. The log's own redaction (utils/redactCredentials.ts) reads
 * free text, where it cannot tell `token@host` from an email, nor a password
 * holding a / or a # from the end of the address. Here it is known.
 */
const addressForLog = (address: string): string =>
  address.replace(/^(https?:\/\/)?.*@/is, `$1${REDACTED_PLACEHOLDER}@`);

/**
 * Credentials holding a character that ends an address' authority. The
 * platform then reads the host and the port out of them, and its error can
 * quote what it read: a piece of the password.
 */
const BROKEN_CREDENTIALS_PATTERN = /[\s/\\?#].*@/s;

/**
 * The host in an address whose scheme is already off, read the way the
 * probe's URL is built from it: what precedes the path, less any credentials
 * in front and the port behind, and without the brackets of an IPv6 address.
 *
 * Not parseServerInput: that one reads the address for the server URL field,
 * takes `admin@host` for the host and gives up on `user:password@host`, and
 * where the two readings differ the host is not found and stays in the log.
 */
const hostNameOf = (host: string): string => {
  const authority = host.split(/[/\\?#]/)[0];
  return authority
    .slice(authority.lastIndexOf("@") + 1)
    .replace(/:\d*$/, "")
    .replace(/^\[|\]$/g, "");
};

/**
 * What a failed probe says for itself, fit to be a log message.
 *
 * A log message is mirrored into Sentry as a breadcrumb, and the scrubber on
 * the way there (utils/sentry.ts) knows a host by its scheme or as an IPv4
 * address and by nothing else. A platform's network error names the host in
 * words of its own ('Unable to resolve host "…"', "pretending to be “…”"),
 * so the name is taken out here, where it is known. Only the first line is
 * kept: a certificate error goes on to list the names the certificate is
 * for, which are the same server's.
 *
 * @param host The address as it is probed, without its scheme.
 */
function describeProbeFailure(error: string, host: string): string {
  const detail = error.split("\n")[0];
  const hostName = hostNameOf(host);
  return hostName
    ? detail.replace(new RegExp(escapeRegExp(hostName), "gi"), REDACTED_SERVER)
    : detail;
}

/**
 * Probes a user-entered address for a Jellyfin server and returns the URL
 * that answered. An explicitly typed scheme is trusted as-is — a typed
 * `http://` is never upgraded and a typed `https://` never silently
 * downgraded; only schemeless input probes https first, http as fallback.
 *
 * Custom proxy headers are attached so a server behind Cloudflare Access (or a
 * similar gateway) can be reached at all. Passing `customHeaders` — even as an
 * empty list — means "these are the headers the user just entered": they
 * replace whatever is saved and are persisted once the server answers. Omit it
 * to reuse the headers already stored for the server.
 *
 * The headers are secrets: with any set, a schemeless address goes on to http
 * only when https gives no answer at all (refused, timed out, TLS error).
 *
 * @throws ServerTooOldError when the server is reachable but unsupported.
 * @throws HttpNotTriedError when https answered wrong and http was left out.
 * @throws RedirectedElsewhereError in place of either failure, when a redirect
 * had led to another server.
 * @throws HeaderNotSentError when a typed header cannot be sent, or in place of
 * any of these failures but the first when a saved one was left out: the
 * redirect can then be the gateway's own, to its sign-in page.
 */
export async function checkJellyfinServer(
  input: string,
  customHeaders?: CustomHeader[],
  probeTimeoutMs: number = PROBE_TIMEOUT_MS,
  { isWanted = () => true, typedFirst = false }: CheckOptions = {},
): Promise<CheckedServer | undefined> {
  const refused = refusedHeaderName(customHeaders);
  if (refused) throw new HeaderNotSentError(refused);

  const trimmed = input.trim();
  const typedScheme = /^(https?):\/\//i.exec(trimmed)?.[1]?.toLowerCase();
  const host = trimmed.replace(/^https?:\/\//i, "");
  const protocols = typedScheme ? [typedScheme] : ["https", "http"];
  // Jellyfin 12 no longer answers under /emby or /mediabrowser, and older
  // servers answer at the root as well, so the root goes first. The address
  // as typed stays a fallback, for a proxy that serves Jellyfin there, unless
  // the caller wants it first.
  const rootHost = stripLegacyRoutePrefix(host);
  const hosts =
    rootHost === host
      ? [host]
      : typedFirst
        ? [host, rootHost]
        : [rootHost, host];
  const candidates = protocols.flatMap((protocol) =>
    hosts.map((candidate) => ({
      url: `${protocol}://${candidate}`,
      typedUrl: `${protocol}://${host}`,
    })),
  );
  // The address goes with the entry as data, which stays in the log on the
  // device, and not into the message, which is also a Sentry breadcrumb: an
  // address typed without a scheme reads there as it was typed.
  const typed = { address: addressForLog(trimmed) };
  writeInfoLog(
    `Server check: probing via ${protocols.join(", ")} (custom headers: ${
      customHeaders === undefined ? "saved" : customHeaders.length
    })`,
    typed,
  );

  let httpsAnswered = false;
  // Answered with something other than a failure of its own (a 5xx, or a body
  // that never ends).
  let httpsRefused = false;
  let withHeaders = false;
  let notSent: string | undefined;
  // Where the first redirect to another server led. The root is a guess, so
  // where it leads only counts when the address as typed leads nowhere.
  let redirectedTo: string | undefined;
  let rootRedirectedTo: string | undefined;
  for (const { url, typedUrl } of candidates) {
    const isRoot = url !== typedUrl;
    const shownUrl = addressForLog(url);
    // A dead HTTPS port on a LAN IP can leave the connection hanging instead
    // of refusing it, which would block the http fallback forever.
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(), probeTimeoutMs);
    let answered = false;
    let failing = false;
    try {
      // The root has no saved headers of its own yet: it borrows those of
      // the address as typed, and keeps them once they get through.
      const saved = customHeaders ?? getServerCustomHeaders(url);
      const borrowed =
        customHeaders === undefined && isRoot && saved.length === 0;
      const sentHeaders = borrowed ? getServerCustomHeaders(typedUrl) : saved;
      const headers = normalizeCustomHeaders(sentHeaders);
      withHeaders ||= hasHeaders(headers);
      // https answered, even if only to refuse: the headers stay off http. A
      // typed http:// never stops here, as no https probe came before it.
      if (httpsAnswered && withHeaders && url.startsWith("http://")) {
        writeToLog(
          "WARN",
          "Server check: https answered, http not tried with custom headers",
          typed,
        );
        if (httpsRefused && !notSent && !redirectedTo && !rootRedirectedTo)
          throw new HttpNotTriedError();
        break;
      }
      notSent ??= refusedHeaderName(sentHeaders);
      const infoUrl = `${url}${INFO_PATH}`;
      const response = await fetchProbe(infoUrl, abort.signal, headers);
      answered = url.startsWith("https://");
      httpsAnswered ||= answered;
      const elsewhere = redirectedAddress(infoUrl, response.url, INFO_PATH);
      if (isRoot) rootRedirectedTo ??= elsewhere;
      else redirectedTo ??= elsewhere;
      if (!response.ok) {
        failing = response.status >= 500;
        // WARN, not ERROR: probe failures are routine (http probe against an
        // https-only server, typos, offline) and must not become Sentry
        // events — they stay in the local log and breadcrumb trail.
        writeToLog(
          "WARN",
          `Server check: ${shownUrl} answered HTTP ${response.status}`,
        );
        continue;
      }

      const data = (await response.json()) as PublicSystemInfo;
      const supported = isSupportedVersion(data.Version);
      // The root is a guess, and what answers there can be another service
      // than the one typed. What it calls itself goes with the entry as
      // data, out of the breadcrumb, like the server name below.
      if (
        isRoot &&
        (data.ProductName !== JELLYFIN_PRODUCT_NAME || !supported)
      ) {
        writeToLog(
          "WARN",
          `Server check: ${shownUrl} is not the server typed`,
          {
            product: data.ProductName,
            version: data.Version,
          },
        );
        continue;
      }
      if (!supported) throw new ServerTooOldError();
      if (!isWanted()) return undefined;

      // Only persist the headers once they are known to reach the server.
      if (customHeaders !== undefined) {
        updateServerCustomHeaders(url, customHeaders);
      } else if (borrowed && sentHeaders.length > 0) {
        updateServerCustomHeaders(url, sentHeaders);
      }
      // The name is the admin's to choose, and is often the host again.
      writeInfoLog(`Server check: ${shownUrl} OK — v${data.Version}`, {
        name: data.ServerName,
      });
      return {
        url,
        name: data.ServerName || "",
        id: data.Id ?? undefined,
        isRoot: isRoot || undefined,
        // Not response.redirected: Android leaves it false once followed.
        redirected:
          (!!response.url && !isSameUrl(response.url, infoUrl)) || undefined,
      };
    } catch (e) {
      if (e instanceof ServerTooOldError || e instanceof HttpNotTriedError)
        throw e;
      failing = abort.signal.aborted;
      const failure =
        e instanceof Error && BROKEN_CREDENTIALS_PATTERN.test(host)
          ? e.name
          : errorText(e);
      // The error as it came goes with the entry as data: the lines cut
      // from the message are what a user fixing their certificate reads.
      writeToLog(
        "WARN",
        `Server check: ${shownUrl} failed — ${
          abort.signal.aborted
            ? `timed out after ${probeTimeoutMs}ms`
            : describeProbeFailure(failure, host)
        }`,
        { error: failure },
      );
    } finally {
      clearTimeout(timeout);
      httpsRefused ||= answered && !failing;
    }
  }

  // Environmental (wrong address, server down), not an app defect — local
  // log only.
  writeToLog("WARN", "Server check: no protocol worked", {
    ...typed,
    // Not which one: its name can hold a secret, pasted there with it.
    ...(notSent && { headerNotSent: true }),
  });
  if (notSent) throw new HeaderNotSentError(notSent);
  const elsewhere = redirectedTo ?? rootRedirectedTo;
  if (elsewhere) throw new RedirectedElsewhereError(elsewhere);
  return undefined;
}
