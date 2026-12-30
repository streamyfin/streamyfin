import { useLocalSearchParams, useNavigation } from "expo-router";
import type {
  NavigationProp,
  ParamListBase,
} from "expo-router/react-navigation";
import { useAtomValue } from "jotai";
import { useEffect, useState } from "react";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { normalizeHttpBaseUrl } from "@/utils/customHeaders";
import type { CheckedServer } from "@/utils/jellyfin/checkServer";

type LinkParam = string | string[] | undefined;

// A key given twice arrives as a list; the first one counts.
const first = (value: LinkParam): string | undefined =>
  Array.isArray(value) ? value[0] : value;

export type LoginLink = {
  server: string;
  username?: string;
  password?: string;
};

type Options = {
  /**
   * Leaves the server selected so far and connects to the link's, trying its
   * address as written first. Resolves to the server it selected, or undefined
   * when it selected none.
   */
  connect: (link: LoginLink) => Promise<CheckedServer | undefined>;
  /** Signs in on the selected server, and says so when it is refused. */
  signIn: (username: string, password: string) => void;
};

/**
 * Follows a login link: streamyfin://login?server=…, or apiUrl, its older
 * name, with an optional username and password to sign in with. They are sent
 * by themselves to the address the link gives and no other, and over http only
 * when it says http:// itself.
 */
export function useLoginLink({ connect, signIn }: Options) {
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);
  const navigation = useNavigation<NavigationProp<ParamListBase>>();
  const params = useLocalSearchParams<Record<string, string | string[]>>();
  const server = first(params.server ?? params.apiUrl)?.trim();

  // A link's credentials, with the address its server check settled on. They
  // go to that server only: another one may be selected by then.
  const [pending, setPending] = useState<{
    address: string;
    username: string;
    password: string;
  }>();

  // biome-ignore lint/correctness/useExhaustiveDependencies(connect): once per link, the effect clears the params it reads
  // biome-ignore lint/correctness/useExhaustiveDependencies(navigation.getState): once per link, the effect clears the params it reads
  // biome-ignore lint/correctness/useExhaustiveDependencies(navigation.reset): once per link, the effect clears the params it reads
  // biome-ignore lint/correctness/useExhaustiveDependencies(params.password): once per link, the effect clears the params it reads
  // biome-ignore lint/correctness/useExhaustiveDependencies(params.username): once per link, the effect clears the params it reads
  // biome-ignore lint/correctness/useExhaustiveDependencies(user): once per link, the effect clears the params it reads
  useEffect(() => {
    if (!server) return;
    const username = first(params.username);
    const password = first(params.password);
    // Taken off the route once read: the same link opened again is then a new
    // one, and the password does not stay in the navigation state. Reset, as
    // setParams would leave the whole link in the route's path.
    const state = navigation.getState();
    navigation.reset({
      ...state,
      routes: state.routes.map((route) =>
        route.name === "login" ? { key: route.key, name: "login" } : route,
      ),
    });
    setPending(undefined);
    // Already signed in: on their way Home, with the server they have.
    if (user) return;
    void connect({ server, username, password }).then((selected) => {
      if (!selected || !username || !password) return;
      // Signing in is left to the user when the root stood in for the link's
      // address, as another server may live there, and when https gave way to
      // http, which someone on the network can bring about to read the
      // password.
      if (selected.isRoot) return;
      const maybeHttp = /^http:/i.test(selected.url) || selected.redirected;
      if (maybeHttp && !/^http:/i.test(server)) return;
      // Spelled as the provider selects it, to compare with api.basePath.
      setPending({
        address: normalizeHttpBaseUrl(selected.url),
        username,
        password,
      });
    });
  }, [server]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(signIn): signs in when the link's server is selected, not when signIn changes
  useEffect(() => {
    if (!pending || api?.basePath !== pending.address) return;
    setPending(undefined);
    signIn(pending.username, pending.password);
  }, [api?.basePath, pending]);
}
