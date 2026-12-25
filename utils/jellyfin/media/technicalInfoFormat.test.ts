import { TranscodeReason } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { englishText } from "@/test-utils/englishCatalogue";
import {
  formatTranscodeReason,
  getPlayMethodLabel,
} from "./technicalInfoFormat";

const t = ((key: string, options?: { defaultValue?: string }) =>
  englishText(key) ?? options?.defaultValue ?? key) as unknown as TFunction;

test.each([
  ["DirectPlay", "Direct play"],
  ["DirectStream", "Direct stream"],
  ["Transcode", "Transcoding"],
] as const)("%s has a translated name", (method, label) => {
  expect(getPlayMethodLabel(method, t)).toBe(label);
});

// The server adds reasons over time: one without a name shows as the server spells it.
test("every reason the server gives has a translated name, a later one its own", () => {
  const unnamed = Object.values(TranscodeReason).filter(
    (reason) => formatTranscodeReason(reason, t) === reason,
  );
  expect(unnamed).toEqual([]);
  expect(formatTranscodeReason("SomethingNewer", t)).toBe("SomethingNewer");
});
