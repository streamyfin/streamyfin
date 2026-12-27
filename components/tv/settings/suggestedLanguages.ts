import type { CultureDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  type ResolvedOption,
  sameChoice,
} from "@/components/settings/rows/options";
import { ORIGINAL_LANGUAGE } from "@/utils/jellyfin/serverVersion";

const cultureOf = ({ value }: ResolvedOption) => value as CultureDto | null;

/**
 * The languages a list of about 200 starts with: the one in use, the original
 * language, those of the device and of the app, English, then none. Each once,
 * and only those the list offers.
 */
export const suggestedLanguages = (
  options: readonly ResolvedOption[],
  current: unknown,
  /** Language tags, the likeliest first: "fr-CA". */
  tags: readonly string[],
): ResolvedOption[] => {
  const codes = [...tags, "en"].map((tag) => tag.split("-")[0].toLowerCase());
  const likely = [
    options.find(({ value }) => sameChoice(value, current)),
    options.find(
      (option) =>
        cultureOf(option)?.ThreeLetterISOLanguageName === ORIGINAL_LANGUAGE,
    ),
    ...codes.map((code) =>
      options.find(
        (option) => cultureOf(option)?.TwoLetterISOLanguageName === code,
      ),
    ),
    options.find(({ value }) => value === null),
  ];
  return [...new Set(likely)].filter((option) => option !== undefined);
};
