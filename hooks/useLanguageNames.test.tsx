import type {
  BaseItemDto,
  CultureDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import type { Jellyfin12MediaStream } from "@/utils/jellyfin/trackLabel";
import { useLanguageNames } from "./useLanguageNames";

jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom(null),
}));

const CULTURES: CultureDto[] = [
  { DisplayName: "German", ThreeLetterISOLanguageName: "deu" },
  { DisplayName: "Spanish; Castilian", ThreeLetterISOLanguageName: "spa" },
  { DisplayName: "Portuguese", ThreeLetterISOLanguageName: "por" },
];

const itemsWith = (...streams: Jellyfin12MediaStream[]): BaseItemDto[] => [
  {
    Id: "episode-1",
    MediaSources: [
      { MediaStreams: streams.map((s) => ({ Type: "Audio" as const, ...s })) },
    ],
  },
];

const setup = () => {
  const api = makeApi();
  api.mock.onGet().reply(200, CULTURES);
  getDefaultStore().set(apiAtom, api);
  return api;
};

test("names a language as Jellyfin 12 does, without asking for the list", async () => {
  const api = setup();
  const items = itemsWith({ Language: "ger", LocalizedLanguage: "Tyska" });
  const { result } = await renderHook(() => useLanguageNames(items), {
    wrapper: QueryWrapper,
  });
  expect(result.current("deu")).toBe("Tyska");
  expect(api.mock.history.get).toHaveLength(0);
});

// Jellyfin 12 names the language of audio and subtitles only, and the video
// stream comes first.
test.each([
  ["the video stream", { Type: "Video" as const, Language: "ger" }],
  ["a track it named none for", { Language: "ger" }],
])("finds the name behind %s", async (_, first) => {
  const api = setup();
  const items = itemsWith(first, {
    Language: "ger",
    LocalizedLanguage: "Tyska",
  });
  const { result } = await renderHook(() => useLanguageNames(items), {
    wrapper: QueryWrapper,
  });
  expect(result.current("ger")).toBe("Tyska");
  expect(api.mock.history.get).toHaveLength(0);
});

test("tells apart the languages Jellyfin 12 sends by the same name", async () => {
  setup();
  const named = (Language: string, LocalizedLanguage: string) => ({
    Language,
    LocalizedLanguage,
  });
  const items = itemsWith(
    named("es-419", "Spanish"),
    named("spa", "Spanish"),
    named("enm", "English"),
    named("eng", "English"),
    named("eng", "English"),
  );
  const { result } = await renderHook(() => useLanguageNames(items), {
    wrapper: QueryWrapper,
  });
  expect(["spa", "es-419", "eng", "enm"].map(result.current)).toEqual([
    "Spanish",
    "Spanish (es-419)",
    "English",
    "English (enm)",
  ]);
});

test("names it from the server's list of languages before that", async () => {
  setup();
  const items = itemsWith({ Language: "ger" }, { Language: "spa" });
  const { result } = await renderHook(() => useLanguageNames(items), {
    wrapper: QueryWrapper,
  });
  // Until the list is here, the code stands in.
  expect(result.current("ger")).toBe("ger");
  await waitFor(() => expect(result.current("ger")).toBe("German"));
  expect(result.current("spa")).toBe("Spanish");
  expect(result.current("xyz")).toBe("xyz");
});

test("tells a region's track from a plain one of the same language", async () => {
  setup();
  const items = itemsWith({ Language: "por" }, { Language: "pt-BR" });
  const { result } = await renderHook(() => useLanguageNames(items), {
    wrapper: QueryWrapper,
  });
  await waitFor(() => expect(result.current("por")).toBe("Portuguese"));
  expect(result.current("pt-BR")).toBe("Portuguese (pt-BR)");
});
