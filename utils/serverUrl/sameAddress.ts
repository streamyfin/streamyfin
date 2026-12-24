import { getExplicitServerUrl, isHttpUrl } from "./candidates";

/** One text per address: host in lower case, no default port, no last slash. */
const canonical = (address: string): string => {
  const typed = address.trim();
  // The parser reads no IPv6 host.
  const ipv6 = /^https?:\/\/\[/i.test(typed) && isHttpUrl(typed);
  const url = ipv6 ? typed : getExplicitServerUrl(typed);
  if (!url) return typed;
  const { protocol, host, pathname } = new URL(url);
  return `${protocol}//${host}${pathname.replace(/\/+$/, "")}`;
};

/**
 * Whether two addresses lead to the same server, however each was written.
 * False when either is missing, and for another scheme: what may go to an
 * https address may not go to the same host in clear text.
 */
export const sameServerAddress = (
  a: string | null | undefined,
  b: string | null | undefined,
): boolean => !!a?.trim() && !!b?.trim() && canonical(a) === canonical(b);
