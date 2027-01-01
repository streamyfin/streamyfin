import { TranscodeReason } from "@jellyfin/sdk/lib/generated-client/models";
import type { TFunction } from "i18next";
import { englishText } from "@/test-utils/englishCatalogue";
import { transcodeReasonLabel } from "./transcodeReasonLabel";

const t = ((key: string) => englishText(key) ?? key) as unknown as TFunction;

// The server adds reasons over time: one without a name shows as the server spells it.
test("every reason the server gives has a translated name, a later one its own", () => {
  const unnamed = Object.values(TranscodeReason).filter((reason) => {
    const label = transcodeReasonLabel(t, reason);
    return label === reason || label.includes("transcode_reasons");
  });
  expect(unnamed).toEqual([]);
  expect(transcodeReasonLabel(t, "SomethingNewer")).toBe("SomethingNewer");
});
