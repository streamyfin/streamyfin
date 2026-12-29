/**
 * The settings manifest: every setting of the registry as plain JSON, which the
 * plugin reads instead of the app's TypeScript. It is built from the registry,
 * its layout, the English strings and the app's languages, and committed.
 *
 *     bun run settings:manifest
 *
 * writes it; a test fails while the committed file is stale. The schema and the
 * order of changes with the plugin are in docs/conventions/settings.md.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { type LayoutPage, SETTINGS_LAYOUT } from "@/utils/settings/layout";
import {
  isInternal,
  RETIRED_SETTINGS,
  SETTINGS_REGISTRY,
} from "@/utils/settings/registry";
import type {
  PageId,
  SectionId,
  SettingCondition,
  SettingEntry,
  SettingKey,
  SettingScope,
  SettingUnit,
  ShownOn,
  ValueKind,
} from "@/utils/settings/types";

export const SETTINGS_MANIFEST_PATH = "utils/settings/settings-manifest.json";
export const SETTINGS_MANIFEST_SCHEMA = 1;

const ROOT = join(__dirname, "..");

/** One setting as the plugin's generator wrote it before the manifest. */
export interface LegacyEntry {
  key: string;
  type: string;
  default: unknown;
  hasDefault: boolean;
  noDefaultReason: "none" | "platform" | null;
  wireDefault: unknown;
  wireNote: string | null;
  wireNames?: string[];
  options?: LegacyOption[];
}

export interface LegacyOption {
  value: string;
  label: string;
}

/** A choice; `label` is null for a number that reads through its unit. */
export interface ManifestChoice {
  value: unknown;
  label: string | null;
}

export type ManifestControl =
  | { kind: "switch" | "stepper" }
  | { kind: "text"; placeholder: string | null }
  | {
      kind: "select" | "multiselect";
      choices: ManifestChoice[];
      unoffered: { values: unknown[]; reason: string } | null;
    }
  | { kind: "select" | "multiselect"; source: string }
  | { kind: "custom"; component: string };

export interface ManifestSetting extends LegacyEntry {
  // Contract: a change here needs a plugin PR first.
  value: { kind: ValueKind; name: string | null; members: unknown[] | null };
  declared: boolean;
  notDeclaredReason: string | null;
  secret: boolean;
  onlyLocked: string | null;
  // Presentation: the plugin takes a change here at its next regeneration.
  title: string | null;
  description: string | null;
  page: PageId | null;
  group: string | null;
  platforms: ShownOn | null;
  control: ManifestControl | null;
  bounds: { min: number; max: number } | null;
  step: number | null;
  unit: SettingUnit | null;
  dependsOn: {
    enabledWhen: SettingCondition | null;
    visibleWhen: SettingCondition | null;
  } | null;
  internal: string | null;
  scope: SettingScope;
}

export interface ManifestGroup {
  id: string;
  title: string | null;
  description: string | null;
  settings: SettingKey[];
}

export interface ManifestPage {
  id: PageId;
  /** Null for the account page, which opens from the profile header. */
  section: SectionId | null;
  title: string;
  groups: ManifestGroup[];
}

export interface SettingsManifest {
  schema: number;
  sections: { id: SectionId; title: string; pages: PageId[] }[];
  pages: ManifestPage[];
  settings: ManifestSetting[];
  retired: { key: string; default: unknown; reason: string }[];
}

/** The settings the plugin's own generator lists `options` for, and no other. */
const LEGACY_OPTION_KEYS: readonly SettingKey[] = [
  "castReceiverChannel",
  "hiddenHomeHeroMediaTypes",
  "hiddenHomeHeroSections",
  "preferedLanguage",
];

const SIMPLE_TYPES: Partial<Record<ValueKind, string>> = {
  boolean: "boolean",
  integer: "number",
  decimal: "number",
  text: "string",
};

// The order the plugin's generator sorts in, whatever the machine's locale.
const byCodeUnit = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const englishStrings = JSON.parse(
  readFileSync(join(ROOT, "translations", "en.json"), "utf8"),
);

const english = (key: string): string => {
  const text = key
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        typeof node === "object" && node !== null
          ? (node as Record<string, unknown>)[part]
          : undefined,
      englishStrings,
    );
  if (typeof text !== "string" || text === "") {
    throw new Error(`translations/en.json has no string for ${key}`);
  }
  return text;
};

const englishOrNull = (key: string | undefined) =>
  key === undefined ? null : english(key);

/**
 * A value as JSON writes it: an undefined field left out, and anything JSON
 * cannot carry refused, so the file says exactly what the registry holds.
 */
const toJson = (value: unknown, where: string): unknown => {
  if (value === null || ["boolean", "string"].includes(typeof value)) {
    return value;
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) return value;
    throw new Error(`${where} is ${value}, which JSON cannot carry`);
  }
  if (Array.isArray(value)) {
    return value.map((item, index) => toJson(item, `${where}[${index}]`));
  }
  if (
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => item !== undefined)
        .map(([field, item]) => [field, toJson(item, `${where}.${field}`)]),
    );
  }
  throw new Error(`${where} is a ${typeof value}, not a value JSON can carry`);
};

/**
 * The app's languages, read from i18n.ts rather than imported: that module
 * starts i18next on the device's locale as it loads, which needs React Native.
 */
const appLanguages = (): LegacyOption[] => {
  const path = join(ROOT, "i18n.ts");
  const source = ts.createSourceFile(
    path,
    readFileSync(path, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const initializers = new Map<string, ts.Expression>();
  for (const statement of source.statements) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        initializers.set(declaration.name.text, declaration.initializer);
      }
    }
  }

  // APP_LANGUAGES = _APP_LANGUAGES = [ ... ].sort(...)
  let list = initializers.get("APP_LANGUAGES");
  while (list && !ts.isArrayLiteralExpression(list)) {
    if (ts.isIdentifier(list)) {
      list = initializers.get(list.text);
    } else if (
      ts.isCallExpression(list) &&
      ts.isPropertyAccessExpression(list.expression) &&
      list.expression.name.text === "sort"
    ) {
      list = list.expression.expression;
    } else {
      list = undefined;
    }
  }
  if (!list) {
    throw new Error("i18n.ts: APP_LANGUAGES is no longer a list written there");
  }

  return list.elements.map((element, index) => {
    const fields = new Map<string, string>();
    if (ts.isObjectLiteralExpression(element)) {
      for (const property of element.properties) {
        if (
          ts.isPropertyAssignment(property) &&
          ts.isStringLiteral(property.initializer)
        ) {
          fields.set(property.name.getText(source), property.initializer.text);
        }
      }
    }
    const value = fields.get("value");
    const label = fields.get("label");
    if (!value || !label) {
      throw new Error(
        `i18n.ts: APP_LANGUAGES[${index}] is not a { label, value } pair of strings`,
      );
    }
    return { value, label };
  });
};

type AnyEntry = SettingEntry<SettingKey>;
type AnyControl = Exclude<AnyEntry, { internal: string }>["control"];

const choiceLabel = (option: { labelKey?: string; name?: string }) =>
  option.labelKey !== undefined
    ? english(option.labelKey)
    : (option.name ?? null);

const toControl = (control: AnyControl, key: string): ManifestControl => {
  switch (control.kind) {
    case "switch":
    case "stepper":
      return { kind: control.kind };
    case "text":
      return {
        kind: "text",
        placeholder: englishOrNull(control.placeholderKey),
      };
    case "custom":
      return { kind: "custom", component: control.component };
    case "select":
    case "multiselect":
      if ("source" in control) {
        return { kind: control.kind, source: control.source };
      }
      return {
        kind: control.kind,
        choices: control.options.map((option, index) => ({
          value: toJson(option.value, `${key} choice ${index}`),
          label: choiceLabel(option),
        })),
        unoffered:
          "unoffered" in control && control.unoffered
            ? {
                values: control.unoffered.values.map((value, index) =>
                  toJson(value, `${key} unoffered ${index}`),
                ),
                reason: control.unoffered.reason,
              }
            : null,
      };
  }
};

/** Every value an enum, or a list of members, can hold, from its control. */
const membersOf = (entry: AnyEntry, key: string): unknown[] | null => {
  if (isInternal(entry)) return null;
  const controls = [
    entry.control,
    ...Object.values(entry.variants ?? {}).map((variant) => variant?.control),
  ];
  const members: unknown[] = [];
  for (const control of controls) {
    if (!control || !("options" in control)) continue;
    const unoffered = "unoffered" in control ? control.unoffered : undefined;
    for (const value of [
      ...control.options.map((option) => option.value),
      ...(unoffered?.values ?? []),
    ]) {
      if (!members.includes(value)) members.push(toJson(value, key));
    }
  }
  return members.length > 0 ? members : null;
};

/** The page and group each setting is placed in, from the layout. */
const placements = () => {
  const placed = new Map<SettingKey, { page: PageId; group: string }>();
  const pages = [
    ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
    SETTINGS_LAYOUT.account,
  ];
  for (const page of pages) {
    for (const group of page.groups) {
      for (const row of group.rows) {
        if (!(row in SETTINGS_REGISTRY)) continue;
        const key = row as SettingKey;
        if (placed.has(key)) {
          throw new Error(`${key} is placed twice in the layout`);
        }
        placed.set(key, { page: page.id, group: group.id });
      }
    }
  }
  return placed;
};

/**
 * The name of the value's type, or of a list's members, when it has one: null
 * for a type written out (a union, `CultureDto | null`) or a primitive.
 */
const valueName = (kind: ValueKind, type: string): string | null => {
  const name = kind === "list" ? type.replace(/\[\]$/, "") : type;
  return /^[A-Za-z_]\w*$/.test(name) &&
    !["boolean", "number", "string"].includes(name)
    ? name
    : null;
};

const legacyOptions = (entry: AnyEntry, key: string): LegacyOption[] => {
  const control = isInternal(entry) ? undefined : entry.control;
  let options: LegacyOption[];
  if (control && "source" in control && control.source === "appLanguages") {
    options = appLanguages();
  } else if (control && "options" in control) {
    options = control.options.map((option) => {
      const label = choiceLabel(option);
      if (typeof option.value !== "string" || label === null) {
        throw new Error(
          `${key}: an option is not a { label, value } pair of strings`,
        );
      }
      return { value: option.value, label };
    });
  } else {
    throw new Error(`${key} carried options, but its control offers none`);
  }
  return options.sort((a, b) => byCodeUnit(a.value, b.value));
};

const toSetting = (
  key: SettingKey,
  placed: ReturnType<typeof placements>,
): ManifestSetting => {
  const entry: AnyEntry = SETTINGS_REGISTRY[key];

  const type = entry.tsType ?? SIMPLE_TYPES[entry.kind];
  if (type === undefined) {
    throw new Error(
      `${key}: a setting of kind ${entry.kind} needs its tsType, the text of its member in type Settings`,
    );
  }

  const none = entry.default === null || entry.default === undefined;
  const platform = Object.keys(entry.platformDefaults ?? {}).length > 0;
  const wire = entry.plugin;
  const legacy: LegacyEntry = {
    key,
    type,
    default: none || platform ? null : toJson(entry.default, key),
    hasDefault: !none && !platform,
    noDefaultReason: platform ? "platform" : none ? "none" : null,
    wireDefault:
      wire?.wireDefault === undefined
        ? null
        : toJson(wire.wireDefault, `${key} wireDefault`),
    wireNote: wire?.wireNote ?? null,
  };
  if (wire?.wireNames) {
    legacy.wireNames = [...wire.wireNames].sort(byCodeUnit);
  }
  if (LEGACY_OPTION_KEYS.includes(key)) {
    legacy.options = legacyOptions(entry, key);
  }

  const shown = isInternal(entry) ? null : entry;
  const control = shown?.control;
  const stepper = control?.kind === "stepper" ? control : null;
  const where = placed.get(key);
  if (shown && !where) {
    throw new Error(`${key} is shown but placed nowhere in the layout`);
  }
  const dependsOn =
    shown?.enabledWhen || shown?.visibleWhen
      ? {
          enabledWhen: shown.enabledWhen ?? null,
          visibleWhen: shown.visibleWhen ?? null,
        }
      : null;

  return {
    ...legacy,
    value: {
      kind: entry.kind,
      name: valueName(entry.kind, type),
      members: membersOf(entry, key),
    },
    declared: wire?.notDeclared === undefined,
    notDeclaredReason: wire?.notDeclared ?? null,
    secret: shown?.secret === true,
    onlyLocked: wire?.onlyLocked ?? null,
    title: shown ? english(shown.titleKey) : null,
    description: englishOrNull(shown?.descriptionKey),
    page: where?.page ?? null,
    group: where?.group ?? null,
    platforms: shown ? { ...shown.platforms } : null,
    control: control ? toControl(control, key) : null,
    bounds: stepper ? { min: stepper.min, max: stepper.max } : null,
    step: stepper ? stepper.step : null,
    unit: control && "unit" in control ? (control.unit ?? null) : null,
    dependsOn: dependsOn && (toJson(dependsOn, key) as typeof dependsOn),
    internal: isInternal(entry) ? entry.internal : null,
    scope: entry.scope,
  };
};

const toPage = (page: LayoutPage, section: SectionId | null): ManifestPage => ({
  id: page.id,
  section,
  title: english(page.titleKey),
  groups: page.groups.map((group) => ({
    id: group.id,
    title: group.titleKey ? english(group.titleKey) : (group.name ?? null),
    description: englishOrNull(group.descriptionKey),
    settings: group.rows.filter(
      (row): row is SettingKey => row in SETTINGS_REGISTRY,
    ),
  })),
});

/** The manifest, built from the registry, the layout and the English strings. */
export const buildSettingsManifest = (): SettingsManifest => {
  const placed = placements();
  const keys = (Object.keys(SETTINGS_REGISTRY) as SettingKey[]).sort(
    byCodeUnit,
  );
  return {
    schema: SETTINGS_MANIFEST_SCHEMA,
    sections: SETTINGS_LAYOUT.sections.map((section) => ({
      id: section.id,
      title: english(section.titleKey),
      pages: section.pages.map((page) => page.id),
    })),
    pages: [
      ...SETTINGS_LAYOUT.sections.flatMap((section) =>
        section.pages.map((page) => toPage(page, section.id)),
      ),
      toPage(SETTINGS_LAYOUT.account, null),
    ],
    settings: keys.map((key) => toSetting(key, placed)),
    retired: [...RETIRED_SETTINGS]
      .sort((a, b) => byCodeUnit(a.key, b.key))
      .map((one) => ({
        key: one.key,
        default: toJson(one.default, one.key),
        reason: one.reason,
      })),
  };
};

/**
 * The plugin's AppSettingsManifest.json as its generator wrote it from the
 * app's TypeScript: the first nine fields of each setting, in their order.
 */
export const toLegacyEntries = (manifest: SettingsManifest): LegacyEntry[] =>
  manifest.settings.map((setting) => ({
    key: setting.key,
    type: setting.type,
    default: setting.default,
    hasDefault: setting.hasDefault,
    noDefaultReason: setting.noDefaultReason,
    wireDefault: setting.wireDefault,
    wireNote: setting.wireNote,
    ...(setting.wireNames ? { wireNames: setting.wireNames } : {}),
    ...(setting.options ? { options: setting.options } : {}),
  }));

/** Two spaces and a final newline, as the plugin writes its own. */
export const serializeManifest = (value: unknown): string =>
  `${JSON.stringify(value, null, 2)}\n`;

if (require.main === module) {
  const manifest = buildSettingsManifest();
  writeFileSync(
    join(ROOT, SETTINGS_MANIFEST_PATH),
    serializeManifest(manifest),
  );
  console.log(
    `${manifest.settings.length} settings written to ${SETTINGS_MANIFEST_PATH}`,
  );
}
