/**
 * The words a settings row shows for its choices and its value: a label from
 * en.json, a proper name, or a number in its unit. Every unit is one phrase of
 * the catalogue, so each language places its own number, space and sign.
 */
import type { TFunction } from "i18next";
import type {
  OptionSource,
  SettingControl,
  SettingOption,
  SettingUnit,
} from "@/utils/settings/types";

export interface ResolvedOption<V = unknown> {
  readonly value: V;
  readonly label: string;
}

/** The choices a page builds at run time, for the selects that name a source. */
export type OptionSources = Partial<
  Record<OptionSource, readonly ResolvedOption[]>
>;

export interface OptionEnv {
  readonly t: TFunction;
  readonly language: string;
  readonly sources?: OptionSources;
}

export const UNIT_KEYS: Readonly<Record<SettingUnit | "gigabytes", string>> = {
  seconds: "home.settings.units.seconds",
  minutes: "home.settings.units.minutes",
  megabytes: "home.settings.units.megabytes",
  gigabytes: "home.settings.units.gigabytes",
  percent: "home.settings.units.percent",
  // A share of a whole, 0.8, reads as a percentage.
  share: "home.settings.units.percent",
  bitrate: "home.settings.units.megabits",
  speed: "home.settings.units.speed",
  songs: "home.settings.music.lookahead_songs",
};

const MEGABYTES_PER_GIGABYTE = 1024;
const BITS_PER_MEGABIT = 1_000_000;

const numberIn = (value: number, language: string) =>
  new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(value);

export const formatUnit = (
  t: TFunction,
  unit: SettingUnit,
  value: number,
  language: string,
): string => {
  switch (unit) {
    case "megabytes":
      // A whole number of gigabytes reads in gigabytes: 1 GB, not 1,024 MB.
      return value >= MEGABYTES_PER_GIGABYTE &&
        value % MEGABYTES_PER_GIGABYTE === 0
        ? t(UNIT_KEYS.gigabytes, {
            value: numberIn(value / MEGABYTES_PER_GIGABYTE, language),
          })
        : t(UNIT_KEYS.megabytes, { value: numberIn(value, language) });
    case "share":
      return t(UNIT_KEYS.share, {
        value: numberIn(Math.round(value * 100), language),
      });
    case "bitrate":
      return t(UNIT_KEYS.bitrate, {
        value: numberIn(value / BITS_PER_MEGABIT, language),
      });
    case "songs":
      return t(UNIT_KEYS.songs, { count: value });
    default:
      return t(UNIT_KEYS[unit], { value: numberIn(value, language) });
  }
};

const unitOf = (control: SettingControl<unknown>): SettingUnit | undefined =>
  control.kind === "select" || control.kind === "stepper"
    ? control.unit
    : undefined;

const labelOfOption = (
  option: SettingOption<unknown>,
  unit: SettingUnit | undefined,
  env: OptionEnv,
): string => {
  if (option.labelKey) return env.t(option.labelKey);
  if (option.name) return option.name;
  if (unit && typeof option.value === "number") {
    return formatUnit(env.t, unit, option.value, env.language);
  }
  return String(option.value);
};

/** The choices of a select or a multiple select, in the registry's order. */
export const optionsOf = (
  control: SettingControl<unknown>,
  env: OptionEnv,
): ResolvedOption[] => {
  if (control.kind !== "select" && control.kind !== "multiselect") return [];
  if ("source" in control) {
    const given = env.sources?.[control.source];
    // A page that forgot them would draw an empty menu.
    if (!given) {
      throw new Error(
        `The page gives no "${control.source}" choices: pass them in its sources.`,
      );
    }
    return [...given];
  }
  const unit = unitOf(control);
  return (control.options as readonly SettingOption<unknown>[]).map(
    (option) => ({
      value: option.value,
      label: labelOfOption(option, unit, env),
    }),
  );
};

type Named = {
  readonly ThreeLetterISOLanguageName?: unknown;
  readonly DisplayName?: unknown;
  readonly key?: unknown;
  readonly Id?: unknown;
  readonly Name?: unknown;
};

/**
 * What a choice that is an object is known by, as the old screens matched it:
 * a culture by its language code, a quality by its key, a library by its id. The profile seed and
 * the plugin send them with other fields than the server's list.
 */
const identityOf = (value: object): string => {
  const named = value as Named;
  if (typeof named.ThreeLetterISOLanguageName === "string") {
    return `language:${named.ThreeLetterISOLanguageName}`;
  }
  if (typeof named.key === "string") return `key:${named.key}`;
  if (typeof named.Id === "string") return `id:${named.Id}`;
  return JSON.stringify(value);
};

/** Choices can be objects (a culture): the same value, not the same instance. */
export const sameChoice = (a: unknown, b: unknown): boolean =>
  Object.is(a, b) ||
  (typeof a === "object" &&
    a !== null &&
    typeof b === "object" &&
    b !== null &&
    identityOf(a) === identityOf(b));

/** A list with an item added, or taken out when it was in. */
export const toggled = (
  list: readonly unknown[],
  item: unknown,
): readonly unknown[] =>
  list.some((chosen) => sameChoice(chosen, item))
    ? list.filter((chosen) => !sameChoice(chosen, item))
    : [...list, item];

/** The words an object value carries itself, when no choice names it. */
const ownNameOf = (value: object): string | undefined => {
  const named = value as Named;
  for (const name of [
    named.DisplayName,
    named.key,
    named.ThreeLetterISOLanguageName,
    named.Name,
  ]) {
    if (typeof name === "string" && name !== "") return name;
  }
  return undefined;
};

/**
 * What a row shows for its value. A value an older build stored outside
 * today's choices still reads, through its unit. A list with a choice no name
 * is known for reads as its count: an id says nothing.
 */
export const labelOf = (
  control: SettingControl<unknown>,
  value: unknown,
  env: OptionEnv,
  options: readonly ResolvedOption[] = optionsOf(control, env),
): string => {
  if (Array.isArray(value)) {
    if (value.length === 0) return env.t("common.none");
    const labels = value.map(
      (item) => options.find((option) => sameChoice(option.value, item))?.label,
    );
    return labels.includes(undefined)
      ? env.t("library.filters.selected_count", { count: value.length })
      : labels.join(", ");
  }
  const match = options.find((option) => sameChoice(option.value, value));
  if (match) return match.label;
  if (value === undefined || value === null || value === "") {
    return env.t("common.none");
  }
  const unit = unitOf(control);
  if (typeof value === "number") {
    return unit
      ? formatUnit(env.t, unit, value, env.language)
      : numberIn(value, env.language);
  }
  if (typeof value === "object")
    return ownNameOf(value) ?? env.t("common.none");
  return String(value);
};
