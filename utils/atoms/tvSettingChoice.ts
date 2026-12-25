import { atom } from "jotai";
import type { OptionSources } from "@/components/settings/rows/options";
import type { SettingRowEnv } from "@/hooks/useSettingRow";
import type { SettingKey } from "@/utils/settings/types";

/**
 * The setting whose choices the TV shows on their own page, with what its page
 * gave its row: the page of choices reads and writes it as the row does.
 */
export interface TVSettingChoice {
  readonly settingKey: SettingKey;
  readonly env: SettingRowEnv;
  readonly sources?: OptionSources;
  /** Where the setting is, under the panel. */
  readonly place: string;
}

export const tvSettingChoiceAtom = atom<TVSettingChoice | null>(null);
