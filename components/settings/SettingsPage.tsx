import {
  type ComponentType,
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useMemo,
} from "react";
import { useTranslation } from "react-i18next";
import { Platform, ScrollView, View } from "react-native";
import { SETTINGS_GROUP_GAP } from "@/constants/Settings";
import { useMediaPreferences } from "@/hooks/useMediaPreferences";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { type SettingRowEnv, useRowContext } from "@/hooks/useSettingRow";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import {
  type KeylessRowId,
  type LayoutGroup,
  type LayoutPage,
  rowsOf,
  SETTINGS_LAYOUT,
  settingRowKey,
} from "@/utils/settings/layout";
import { isInternal, SETTINGS_REGISTRY } from "@/utils/settings/registry";
import { platformFamilyOf, resolveRow } from "@/utils/settings/rowModel";
import type { SearchEntry } from "@/utils/settings/search";
import type {
  CustomControl,
  PageId,
  PlatformFamily,
  SettingKey,
} from "@/utils/settings/types";
import type { OptionSources } from "./rows/options";
import { ResultLink, ResultRow } from "./rows/SearchResult";
import { SettingRowView } from "./rows/SettingRowView";
import {
  GroupFooter,
  GroupHeader,
  RowSeparator,
  SettingsGroup,
} from "./rows/SettingsGroup";
import type { TextRowProps } from "./rows/TextRow";
import { cultureChoices } from "./sources";

const PAGES: readonly LayoutPage[] = [
  ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
  SETTINGS_LAYOUT.account,
];

const pageOf = (id: PageId): LayoutPage => {
  const page = PAGES.find((candidate) => candidate.id === id);
  if (!page) throw new Error(`No settings page ${id} in the layout.`);
  return page;
};

/** A row that writes to the Jellyfin profile, shown on this platform. */
const writesToProfile = (page: PageId, platform: PlatformFamily): boolean =>
  rowsOf(page, platform).some((row) => {
    const key = settingRowKey(row);
    if (key === null) return false;
    const entry = SETTINGS_REGISTRY[key];
    return !isInternal(entry) && entry.write === "media";
  });

const customOf = (row: string): CustomControl | null => {
  const key = settingRowKey(row as never);
  if (key === null) return null;
  const entry = SETTINGS_REGISTRY[key];
  if (isInternal(entry)) return null;
  return entry.control.kind === "custom"
    ? entry.control.component
    : (entry.drawnBy ?? null);
};

const NO_PROFILE_WRITER: SettingRowEnv["updateMediaSettings"] = () => {
  throw new Error("This settings page has no Jellyfin profile writer.");
};

/** A piece that draws its own group, which the page does not put in a second card. */
const OWN_GROUP: ReadonlySet<CustomControl | KeylessRowId> = new Set<
  CustomControl | KeylessRowId
>([
  "remotePlaybackQuality",
  "castReceiver",
  "custom-headers",
  "local-network",
  "streamystats-headers",
  "marlin-headers",
]);

/** The piece a row is drawn by: its custom control, or the row itself. */
const pieceNameOf = (row: string): CustomControl | KeylessRowId =>
  customOf(row) ?? (row as KeylessRowId);

const drawsOwnGroup = (row: string): boolean => OWN_GROUP.has(pieceNameOf(row));

/**
 * What the search found on a page. A page drawn under it gives those rows
 * alone, in that order and without its groups: the same rows, with what the
 * page hands them, so a result sets a setting the way its page does. A piece
 * drawn by hand gives a link to the page instead.
 */
export const FoundRowsContext = createContext<readonly SearchEntry[] | null>(
  null,
);

/** False while the page only gives its rows to the search, on the settings home. */
export const useIsOwnScreen = (): boolean =>
  useContext(FoundRowsContext) === null;

type Pieces = Partial<Record<KeylessRowId | CustomControl, ReactNode>>;

interface PageProps {
  readonly page: PageId;
  /** The id of the group a link is about: drawn first, so it needs no scroll. */
  readonly firstGroup?: string;
  readonly sources?: OptionSources;
  /** Rows whose choices are still on their way: closed until they come. */
  readonly loading?: SettingRowEnv["loading"];
  readonly pieces?: Pieces;
  /**
   * A group drawn whole by one piece, its cards included: its settings are
   * written by a form of their own (Seerr writes its address once the server
   * answered). The page keeps the group's title and footer.
   */
  readonly groupPieces?: Readonly<Record<string, ReactNode>>;
  /** The field a text setting types in, when the page writes it its own way. */
  readonly textFields?: Partial<
    Record<SettingKey, ComponentType<TextRowProps>>
  >;
}

/** What only the Jellyfin profile gives a page: its writer, the server, the languages. */
interface Profile {
  readonly updateMediaSettings: SettingRowEnv["updateMediaSettings"];
  readonly serverVersion: string | null;
  readonly loading?: SettingRowEnv["loading"];
  readonly sources?: OptionSources;
}

const NO_PROFILE: Profile = {
  updateMediaSettings: NO_PROFILE_WRITER,
  serverVersion: null,
};

/**
 * The page's one Jellyfin profile writer: each call seeds the profile from
 * the server and runs its own queries, so a page mounts it once, here.
 */
const ProfilePage = (props: PageProps) => {
  const { t } = useTranslation();
  const { updateMediaSettings, serverVersion, cultures, isReady } =
    useMediaPreferences();
  const profile = useMemo<Profile>(
    () => ({
      updateMediaSettings,
      serverVersion,
      // The writer drops a language picked before the server's list and version answered.
      loading: isReady ? undefined : new Set(["defaultAudioLanguage"]),
      sources: { cultures: cultureChoices(cultures, t) },
    }),
    [updateMediaSettings, serverVersion, cultures, isReady, t],
  );
  return <PageBody {...props} profile={profile} />;
};

/**
 * A settings page of the phone, drawn from the layout: its groups in order,
 * each with the rows this platform shows, the space between two groups the
 * same everywhere. A group whose rows all hide is left out.
 *
 * The page knows once what each row needs (SyncPlay, the server, the Jellyfin
 * profile), and is handed what only its screen can build: the choices of a
 * source, and the pieces drawn by hand, rows without a setting included. It
 * refuses to draw a row it was not given, rather than lose it in silence.
 */
export const SettingsPage = (props: PageProps) =>
  writesToProfile(props.page, platformFamilyOf(Platform)) ? (
    <ProfilePage {...props} />
  ) : (
    <PageBody {...props} profile={NO_PROFILE} />
  );

/**
 * The groups with the asked one first, and with it the untitled cards that
 * follow: a card of headers does not say whose they are, so it stays under its
 * group. The others keep their order. No group asked, or one the page does not
 * show, changes nothing.
 */
const startingAt = <T extends { readonly group: LayoutGroup }>(
  groups: readonly T[],
  id: string | undefined,
): readonly T[] => {
  const start = groups.findIndex(({ group }) => group.id === id);
  if (start < 0) return groups;
  const next = groups.findIndex(
    ({ group }, index) => index > start && (group.titleKey ?? group.name),
  );
  const end = next < 0 ? groups.length : next;
  return [
    ...groups.slice(start, end),
    ...groups.slice(0, start),
    ...groups.slice(end),
  ];
};

const PageBody = ({
  page,
  firstGroup,
  sources: given,
  loading,
  pieces,
  groupPieces,
  textFields,
  profile,
}: PageProps & { readonly profile: Profile }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { available: syncPlay } = useSyncPlay();
  const platform = platformFamilyOf(Platform);
  const env: SettingRowEnv = useMemo(
    () => ({
      syncPlay,
      serverVersion: profile.serverVersion,
      updateMediaSettings: profile.updateMediaSettings,
      loading: new Set([...(loading ?? []), ...(profile.loading ?? [])]),
    }),
    [syncPlay, loading, profile],
  );
  const sources = useMemo(
    () => ({ ...given, ...profile.sources }),
    [given, profile.sources],
  );
  const context = useRowContext(env);
  const found = useContext(FoundRowsContext);

  const shown = new Set(rowsOf(page, platform));
  const groups = pageOf(page)
    .groups.map((group) => ({
      group,
      rows: group.rows.filter((row) => {
        if (!shown.has(row)) return false;
        const key = settingRowKey(row);
        return key === null || resolveRow(key, context).visible;
      }),
    }))
    .filter(({ rows }) => rows.length > 0);

  const pieceOf = (name: KeylessRowId | CustomControl): ReactNode => {
    const piece = pieces?.[name];
    if (piece === undefined) {
      throw new Error(
        `The ${page} page does not give its "${name}" row: pass it in its pieces.`,
      );
    }
    return piece;
  };

  const settingRow = (key: SettingKey) => (
    <SettingRowView
      key={key}
      settingKey={key}
      env={env}
      sources={sources}
      textField={textFields?.[key]}
    />
  );

  if (found) {
    const drawnWhole = new Set(
      groups.flatMap(({ group, rows }) =>
        groupPieces?.[group.id] === undefined ? [] : rows,
      ),
    );
    const here = new Set(groups.flatMap(({ rows }) => rows));
    return found
      .filter((entry) => here.has(entry.row))
      .map((entry, index) => {
        const key = settingRowKey(entry.row);
        const byHand =
          key === null ||
          customOf(entry.row) !== null ||
          drawnWhole.has(entry.row);
        return (
          <Fragment key={entry.row}>
            {index > 0 ? <RowSeparator /> : null}
            {byHand ? (
              <ResultLink
                entry={entry}
                state={key === null ? undefined : resolveRow(key, context)}
              />
            ) : (
              <ResultRow entry={entry}>{settingRow(key)}</ResultRow>
            )}
          </Fragment>
        );
      });
  }

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left + 16,
        paddingRight: insets.right + 16,
        paddingBottom: insets.bottom + 16,
        paddingTop: Platform.OS === "android" ? 10 : 0,
        gap: SETTINGS_GROUP_GAP,
      }}
    >
      {startingAt(groups, firstGroup).map(({ group, rows }) => {
        const title = group.titleKey ? t(group.titleKey) : group.name;
        const footer = group.descriptionKey
          ? t(group.descriptionKey)
          : undefined;
        const groupPiece = groupPieces?.[group.id];
        if (groupPiece !== undefined) {
          return (
            <View key={group.id} testID={`settings-group-${group.id}`}>
              {title ? <GroupHeader text={title} /> : null}
              {groupPiece}
              {footer ? <GroupFooter text={footer} /> : null}
            </View>
          );
        }
        return rows.every(drawsOwnGroup) ? (
          <Fragment key={group.id}>
            {rows.map((row) => (
              <Fragment key={row}>{pieceOf(pieceNameOf(row))}</Fragment>
            ))}
          </Fragment>
        ) : (
          <SettingsGroup
            key={group.id}
            id={group.id}
            title={title}
            footer={footer}
          >
            {rows.map((row) => {
              const key = settingRowKey(row);
              if (key === null || customOf(row) !== null) {
                return (
                  <Fragment key={row}>{pieceOf(pieceNameOf(row))}</Fragment>
                );
              }
              return settingRow(key);
            })}
          </SettingsGroup>
        );
      })}
    </ScrollView>
  );
};
