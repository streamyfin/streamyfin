import type { TFunction } from "i18next";
import { englishText } from "@/test-utils/englishCatalogue";
import { getPlayMethodLabel } from "./technicalInfoFormat";

const t = ((key: string) => englishText(key) ?? key) as unknown as TFunction;

test.each([
  ["DirectPlay", "Direct play"],
  ["DirectStream", "Direct stream"],
  ["Transcode", "Transcoding"],
] as const)("%s has a translated name", (method, label) => {
  expect(getPlayMethodLabel(method, t)).toBe(label);
});
