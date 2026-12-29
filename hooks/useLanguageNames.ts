import type {
  BaseItemDto,
  CultureDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLocalizationApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useMemo } from "react";
import { CULTURES_STALE_MS } from "@/constants/Query";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  closestLanguageMatches,
  languageKey,
} from "@/utils/jellyfin/subtitleUtils";
import type { Jellyfin12MediaStream } from "@/utils/jellyfin/trackLabel";

/** "Spanish; Castilian" lists the names of one language: the first will do. */
const firstName = (name: string | null | undefined) =>
  name?.split(";")[0].trim() || undefined;

/** The names Jellyfin 12 sent with the tracks, by languageKey. */
const namesSentWith = (items: BaseItemDto[]) => {
  const languages = new Map<
    string,
    { tag: string; name?: string; tracks: number }
  >();
  for (const item of items) {
    for (const stream of (item.MediaSources?.[0]?.MediaStreams ??
      []) as Jellyfin12MediaStream[]) {
      const { Type: type, Language: tag, LocalizedLanguage: name } = stream;
      // Video streams have a language too, which is never sent by name.
      if (!tag || (type !== "Audio" && type !== "Subtitle")) continue;
      const key = languageKey(tag);
      const known = languages.get(key);
      if (known) {
        known.name ??= name ?? undefined;
        known.tracks += 1;
      } else {
        languages.set(key, { tag, name: name ?? undefined, tracks: 1 });
      }
    }
  }

  // "es" and "es-419" are both sent as "Spanish": the tag tells them apart. The
  // one without a region keeps the plain name, or else the most common.
  const plainFirst = [...languages].sort(
    ([a, { tracks: ofA }], [b, { tracks: ofB }]) =>
      Number(a.includes("-")) - Number(b.includes("-")) || ofB - ofA,
  );
  const sent = new Map<string, string>();
  const taken = new Set<string>();
  for (const [key, { tag, name }] of plainFirst) {
    if (!name) continue;
    sent.set(key, taken.has(name) ? `${name} (${tag})` : name);
    taken.add(name);
  }
  return { sent, incomplete: sent.size < languages.size };
};

/**
 * Names the languages of the items' tracks. Jellyfin 12 sends each stream's
 * language by name; before that the server's list of languages has it, the
 * list the settings offer, asked for only when a name is missing.
 */
export function useLanguageNames(
  items: BaseItemDto[],
): (language: string) => string {
  const api = useAtomValue(apiAtom);

  const { sent, incomplete } = useMemo(() => namesSentWith(items), [items]);

  const { data: cultures } = useQuery<CultureDto[]>({
    // The query the media settings fill (useMediaPreferences).
    queryKey: ["cultures"],
    queryFn: async () => {
      if (!api) return [];
      return (await getLocalizationApi(api).getCultures()).data;
    },
    enabled: !!api && incomplete,
    staleTime: CULTURES_STALE_MS,
  });

  return useMemo(() => {
    const known = new Map(sent);
    return (language: string) => {
      const key = languageKey(language);
      const cached = known.get(key);
      if (cached) return cached;
      const [culture] = closestLanguageMatches(
        cultures ?? [],
        language,
        (c) => c.ThreeLetterISOLanguageName,
      );
      const cultureName =
        firstName(culture?.DisplayName) ?? firstName(culture?.Name);
      // The list may only know the language of a "pt-BR" track: its tag then
      // tells the row from that of a plain "por" one.
      const exact =
        culture?.ThreeLetterISOLanguageName != null &&
        languageKey(culture.ThreeLetterISOLanguageName) === key;
      const name = !cultureName
        ? language
        : exact
          ? cultureName
          : `${cultureName} (${language})`;
      known.set(key, name);
      return name;
    };
  }, [sent, cultures]);
}
