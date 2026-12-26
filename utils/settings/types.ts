/**
 * The shape of the settings registry: one entry per key of `Settings`, saying
 * what the value is, how it is set, where it shows and how the plugin sees it.
 *
 * Types only from `utils/atoms/settings.ts`: that module reaches React Native,
 * and the registry is read by scripts and tests that must not.
 */
import type { Settings } from "@/utils/atoms/settings";

export const PLATFORM_FAMILIES = [
  "ios",
  "android",
  "tvos",
  "androidtv",
] as const;
export type PlatformFamily = (typeof PLATFORM_FAMILIES)[number];

export type SettingKey = keyof Settings;

/** A string enum is written as its text, which the compiler checks against the members. */
export type Plain<T> = T extends string ? `${T}` : T;
export type SettingValue<K extends SettingKey> = Plain<Settings[K]>;
type Item<T> = T extends readonly (infer E)[] ? E : never;

/** Where a row shows: `true`, or the reason it is hidden on that platform. */
export type ShownOn = Readonly<Record<PlatformFamily, true | string>>;

export type SectionId =
  | "video-audio"
  | "personalization"
  | "connections"
  | "advanced";

export type PageId =
  | "playback"
  | "gestures"
  | "quality"
  | "audio-subtitles"
  | "segment-skip"
  | "music"
  | "audiobooks"
  | "home"
  | "interface"
  | "notifications"
  | "downloads"
  | "network"
  | "integrations"
  | "video-player"
  | "storage"
  | "logs"
  | "about"
  | "account";

/** How a number reads next to its value; the screens turn it into text. */
export type SettingUnit =
  | "seconds"
  | "minutes"
  | "megabytes"
  | "percent"
  | "share"
  | "bitrate"
  | "speed"
  | "songs";

/** Choices a screen builds at run time, or that still live with a screen. */
export type OptionSource =
  | "appLanguages"
  | "bitrates"
  | "cultures"
  | "libraries"
  | "musicCacheSizes"
  | "playbackSpeeds"
  | "subtitleColors"
  | "subtitleFonts";

/** A piece made by hand, drawn by its own component. */
export type CustomControl = "remotePlaybackQuality" | "castReceiver";

export interface SettingOption<V> {
  readonly value: V;
  /** Translation key of the label; a number without one reads through its unit. */
  readonly labelKey?: string;
  /** A proper name, shown as written in every language. */
  readonly name?: string;
  /** Greyed in the menu until this holds. */
  readonly enabledWhen?: SettingCondition;
}

export interface Unoffered<V> {
  readonly values: readonly V[];
  readonly reason: string;
}

export type SettingControl<V> =
  | { readonly kind: "switch" }
  | {
      readonly kind: "select";
      readonly options: readonly SettingOption<V>[];
      readonly unoffered?: Unoffered<V>;
      readonly unit?: SettingUnit;
    }
  | {
      readonly kind: "select";
      readonly source: OptionSource;
      readonly unit?: SettingUnit;
    }
  | {
      readonly kind: "stepper";
      readonly min: number;
      readonly max: number;
      readonly step: number;
      readonly unit?: SettingUnit;
    }
  | { readonly kind: "text"; readonly placeholderKey?: string }
  | {
      readonly kind: "multiselect";
      readonly options: readonly SettingOption<Item<V>>[];
    }
  | { readonly kind: "multiselect"; readonly source: OptionSource }
  | { readonly kind: "custom"; readonly component: CustomControl };

/** What a row depends on. The screens say why a row is greyed out from its kind. */
export type SettingCondition =
  | {
      [K in SettingKey]: {
        readonly kind: "setting";
        readonly key: K;
        readonly equals: NonNullable<SettingValue<K>>;
      };
    }[SettingKey]
  | { readonly kind: "settingFilled"; readonly key: SettingKey }
  /** What renders: the fully native chrome, or the classic JS controls. */
  | { readonly kind: "player"; readonly is: "native" | "classic" }
  /** What decodes. */
  | { readonly kind: "engine"; readonly is: "mpv" | "exoplayer" }
  | { readonly kind: "syncPlay" }
  | { readonly kind: "tvosVersion"; readonly atLeast: number }
  | { readonly kind: "androidApi"; readonly atLeast: number };

export type ValueKind =
  | "boolean"
  | "integer"
  | "decimal"
  | "text"
  | "enum"
  | "list"
  | "object";

/** What a future backup keeps the value with. */
export type SettingScope = "device" | "deviceType" | "account";

export interface PluginWire {
  /** Older names the plugin still sends the value under. */
  readonly wireNames?: readonly string[];
  /** The default as the plugin writes it, when it differs from the app's. */
  readonly wireDefault?: unknown;
  /** How the app reads what the plugin sends, when it is not the value as is. */
  readonly wireNote?: string;
  /** Why the plugin does not declare it, when it does not. */
  readonly notDeclared?: string;
  /** Why the app applies what the plugin sends only when it is locked, when it does. */
  readonly onlyLocked?: string;
}

interface EntryBase<K extends SettingKey> {
  readonly kind: ValueKind;
  /**
   * The member's text in `type Settings`, which the plugin reads from the
   * manifest. Only where `kind` does not say it: a boolean is `boolean`, an
   * integer or a decimal `number`, a text `string`.
   */
  readonly tsType?: string;
  readonly default: SettingValue<K>;
  /** Where a platform starts from another value than `default`. */
  readonly platformDefaults?: Partial<Record<PlatformFamily, SettingValue<K>>>;
  readonly scope: SettingScope;
  /** `true`, or the reason an admin cannot lock it. */
  readonly lockable: true | string;
  readonly plugin?: PluginWire;
}

export interface PlatformVariant<K extends SettingKey> {
  readonly titleKey: string;
  readonly descriptionKey?: string;
  readonly control?: SettingControl<NonNullable<SettingValue<K>>>;
}

export interface DisplayedEntry<K extends SettingKey> extends EntryBase<K> {
  readonly control: SettingControl<NonNullable<SettingValue<K>>>;
  readonly titleKey: string;
  readonly descriptionKey?: string;
  /** Words people look for it by that its texts do not have, comma separated. */
  readonly searchKey?: string;
  readonly platforms: ShownOn;
  /** The same key, presented another way on some platforms. */
  readonly variants?: Partial<Record<PlatformFamily, PlatformVariant<K>>>;
  /** Greyed out, with its reason, until this holds. */
  readonly enabledWhen?: SettingCondition;
  /** Hidden until this holds. */
  readonly visibleWhen?: SettingCondition;
  readonly secret?: true;
  /** Why a reset leaves it as the user set it, when it does. */
  readonly keptOnReset?: string;
  /** The piece the phone draws it by, when its control says its choices but not what it shows. */
  readonly drawnBy?: CustomControl;
  /** `media`: written through the Jellyfin profile with updateMediaSettings. */
  readonly write?: "media";
}

/** Kept in the settings, but set somewhere else than a settings row. */
export interface InternalEntry<K extends SettingKey> extends EntryBase<K> {
  readonly internal: string;
}

export type SettingEntry<K extends SettingKey> =
  | DisplayedEntry<K>
  | InternalEntry<K>;

export type SettingsRegistry = {
  readonly [K in SettingKey]: SettingEntry<K>;
};

/** A key the app no longer has, that the plugin still serves to the apps in the field. */
export interface RetiredSetting {
  readonly key: string;
  readonly default: unknown;
  readonly reason: string;
}

type Gap<V, Given> = Exclude<V, Given>;
// Empty when every member is given; otherwise one more argument is required,
// which surfaces as "Expected N arguments" at the call.
type Exhaustive<V, Given> = [Gap<V, Given>] extends [never]
  ? []
  : [missing: Gap<V, Given>];

/**
 * A select whose choices the compiler holds to the value's type: every member
 * is offered or named in `unoffered`, and none is foreign to it.
 */
export const selectOf =
  <V>() =>
  <const O extends V, const U extends V = never>(
    options: readonly SettingOption<O>[],
    unoffered?: Unoffered<U>,
    ..._exhaustive: Exhaustive<V, O | U>
  ): SettingControl<V> =>
    unoffered
      ? { kind: "select", options, unoffered }
      : { kind: "select", options };

/** The same, for a list of members. */
export const multiselectOf =
  <V extends readonly unknown[]>() =>
  <const O extends Item<V>>(
    options: readonly SettingOption<O>[],
    ..._exhaustive: Exhaustive<Item<V>, O>
  ): SettingControl<V> => ({ kind: "multiselect", options });
