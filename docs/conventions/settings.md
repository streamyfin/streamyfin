# Settings

Every setting the app stores is declared once, in the settings registry. The registry
says what the value is, how it is set, where it shows, what it depends on, whether an
administrator can lock it and how the plugin sends it. A committed manifest carries all
of that to the Streamyfin plugin, which builds its admin form and its locks from it.

| File | Holds |
| --- | --- |
| `utils/settings/types.ts` | The shape of an entry |
| `utils/settings/registry.ts` | `SETTINGS_REGISTRY`, one entry per key of `type Settings`, and `RETIRED_SETTINGS` |
| `utils/settings/layout.ts` | `SETTINGS_LAYOUT`: sections, pages, groups and rows, in screen order |
| `utils/settings/settings-manifest.json` | The manifest, generated, never edited by hand |
| `scripts/settings-manifest.ts` | Builds the manifest; `bun run settings:manifest` writes it |
| `utils/settings/rowModel.ts`, `hooks/useSettingRow.ts` | One row's state (value, lock, why it is greyed, whether it opens) and its write, for the phone and the TV |
| `utils/settings/reset.ts`, `hooks/useResetSettings.ts` | What a reset of a page or of everything writes, by path (the app's, the Jellyfin profile's, Seerr's), and its writing |
| `utils/accountSettings.ts` | The two settings an account keeps to itself, the addresses of Streamystats and Marlin, stored apart by server and user: `settingsAtom` hands them out with the device's |
| `components/settings/rows/` | The phone's rows, one per kind of control, and a group's header and footer |
| `components/settings/SettingsPage.tsx` | A phone page drawn from the layout, with the Jellyfin profile writer when one of its rows writes to the profile |
| `components/settings/ResetSettings.tsx` | The phone's link at the bottom of a page, and "Reset all settings" on the settings home |
| `components/settings/resetQuestion.ts`, `useResetAll.tsx` | What a reset says it erases, and the reset of everything, for the phone and the TV |
| `components/settings/sources.ts` | The choices a page builds at run time, for the selects that name a source |
| `components/settings/VideoAudioPages.tsx` | The pages of Video and audio, and the video player's: what each hands its page |
| `components/settings/AudiobooksSettingsPage.tsx` | The audiobooks page of Video and audio, with its row that deletes the downloaded books |
| `components/settings/PersonalizationPages.tsx`, `ConnectionPages.tsx`, `AdvancedPages.tsx` | The other pages, by section: the choices and the pieces each hands its page |
| `components/settings/SettingsHome.tsx`, `SettingsHero.tsx` | The phone's settings home: the profile, then the pages of the layout by section |
| `utils/settings/search.ts` | The search: every row a platform shows, by its texts in the app's language, never by a value |
| `hooks/useSettingsSearch.ts`, `components/settings/foundRows.ts` | The search's text and results, and the rows a page draws under them, for the phone and the TV |
| `components/settings/SettingsSearch.tsx`, `rows/SearchResult.tsx` | The phone's search field, on the home, and its results: each page draws its own rows found, a row drawn by hand opens its page |
| `components/settings/AccountPage.tsx` | The account behind the profile; the token is copied, never drawn or logged |
| `utils/settings/pages.ts` | The groups and rows a page shows on a device, for the phone and the TV |
| `utils/settings/steps.ts` | The next value of a number and the list of its values |
| `components/tv/settings/TVSettingsPage.tsx`, `TVSettingsPanel.tsx`, `rows/` | A TV page drawn from the same layout and row model: the rows on the right, what the one under the focus is about on the left |
| `components/tv/settings/TVSettingsHome.tsx` | The root of the TV's Settings tab: the account, then the pages of the layout by section, what each holds on the left |
| `components/tv/settings/TVSettingChoicePage.tsx`, `utils/atoms/tvSettingChoice.ts` | The TV's page of a setting's choices, the one in use checked and under the focus |
| `components/tv/settings/TVSettingsSearchPage.tsx`, `rows/TVSearchResult.tsx` | The TV's search page: the rows found are set from it, a row drawn by hand opens its page |
| `components/tv/settings/TVResetRows.tsx` | The last row of a TV page, which resets it, and "Reset all settings" on the root |
| `components/tv/settings/TVConfirmPage.tsx`, `useTVConfirm.ts`, `utils/atoms/tvConfirm.ts` | A question a TV row asks before it acts, on a page of its own |
| `components/tv/settings/TVVideoAudioPages.tsx` | The TV's pages of Video and audio that hand their page something |
| `utils/settings/routes.ts` | Where a page opens on the phone: `/settings/<page>`, its layout id; and the TV's routes |

## Adding a setting

1. **The type and the default.** Add the key to `type Settings` and its default to
   `defaultValues` in `utils/atoms/settings.ts`, written out as a literal. The plugin's
   generator still reads both there, so keep their place and their form.
2. **The entry.** Add it to `SETTINGS_REGISTRY`, next to the settings of its page: `kind`,
   `default` (the same as in `defaultValues`), `control`, `titleKey` and
   `descriptionKey`, `platforms` with a reason for each platform it is hidden on,
   `scope`, `lockable` (or the reason it cannot be locked), and `plugin` when the plugin
   sends it under another name or form, or does not declare it. A `secret` is never
   logged or seeded. Write `tsType`, the member's text in `type Settings`, when the kind
   does not say it: an enum, a list or an object. Choices go through `selectOf` and
   `multiselectOf`, which make the compiler ask for every member of the type. A choice of
   a select that needs another setting carries an `enabledWhen` of its own: the menu
   greys it until then. `searchKey` names words people look for it by that its title and
   description do not have.
   A reset brings every displayed setting back to the server's free default, or to the
   app's; one it must leave to the user (consent) says why in `keptOnReset`.
   A setting typed by hand (an address, a key) makes the reset of its page ask first:
   give it its sentence in `components/settings/resetQuestion.ts`.
   A setting with declared choices whose row is drawn by hand names its piece in
   `drawnBy`.
3. **The row.** Place the key in a group of `SETTINGS_LAYOUT`, once.
4. **The texts.** Add the title, the description and the labels of the choices to
   `translations/en.json`, one key per whole sentence. The other catalogues come from
   Crowdin.
5. **The manifest.** Run `bun run settings:manifest` and commit the JSON with the change.
6. **The plugin.** See the order below.

A page drawn by `SettingsPage` on the phone, or by `TVSettingsPage` on the TV, shows the
row as soon as the layout places it. That is every page but the phone's Notifications,
which keeps the plugin's own screen. A row without a setting is drawn by a component its
page hands over in `pieces`; a TV page that misses one throws. Two more things stop a TV
page: a row with a `custom` control, which has no drawing there yet, so its `platforms`
give a reason for `tvos` and `androidtv`; and a choice that names a new `source` its page
does not hand over in `sources`.

## What fails when a step is missing

| Missing | What says so |
| --- | --- |
| The entry | `bun run typecheck`: the registry's type asks for every key of `Settings` |
| A default that differs from `defaultValues` | `utils/settings/registry.test.ts`, "starts KEY from the app's default" |
| A choice for a member of the type | `bun run typecheck`, at the `selectOf` call ("Expected N arguments") |
| A reason for a hidden platform | `utils/settings/registry.test.ts`, "says why KEY is hidden where it is" |
| The row | `utils/settings/layout.test.ts`, "places KEY once where it shows" |
| The counts, when a setting is added or moved | `utils/settings/registry.test.ts`, "has one entry per setting, four of them internal", and `utils/settings/layout.test.ts`, "shows on PAGE N settings on a phone and N on a TV" and the total below it |
| A text in `en.json` | `utils/settings/registry.test.ts`, "names every text it shows in en.json", and `bun run i18n:check` |
| `tsType` | `scripts/settings-manifest.test.ts`: the manifest build stops on "KEY: a setting of kind ... needs its tsType" |
| A wrong `tsType` | `scripts/settings-manifest.test.ts`, "is the text of KEY in type Settings" |
| The manifest | `scripts/settings-manifest.test.ts`, "is the committed file": `utils/settings/settings-manifest.json is stale: run bun run settings:manifest and commit it` |

## The order with the plugin

- **A new setting: the plugin first.** The plugin declares it ahead of the app, naming
  the app PR, with no default served. The app PR leaves draft once that has merged.
  After the app merges, a small plugin PR moves the entry into its regular place.
- **A setting retired, a default changed, a list of choices changed: the app first.** The
  plugin PR is ready before, regenerated from the app branch, and merges right after.
  A retired key the plugin still serves to the apps in the field moves to
  `RETIRED_SETTINGS`, with the default those apps use.
- Either way, the app PR says that a lock on the setting does nothing until a plugin
  release declares it.

Rename nothing and change no value shape: a lock an administrator set stops holding,
silently, on every phone already installed.

## The manifest

`utils/settings/settings-manifest.json`, schema 1. It is generated: Biome leaves it out,
and `.gitattributes` folds it in review diffs. Regenerate it, never edit it.

```text
schema     1
sections   [{ id, title, pages: [page id] }], in screen order
pages      [{ id, section, title, groups: [{ id, title, description, settings: [key] }] }]
settings   one per key of type Settings, sorted by key
retired    [{ key, default, reason }], the keys the plugin still serves to older apps
```

Each setting starts with the nine fields the plugin's generator wrote before the
manifest, with the same names and meaning: `key`, `type` (the member's text in
`type Settings`), `default`, `hasDefault`, `noDefaultReason` (`none`, or `platform` when
the default depends on the platform), `wireDefault` and `wireNote` (the form the plugin
sends, when it is not the app's), and, only where they exist, `wireNames` and `options`.
`options` stays on the four settings the plugin lists it for.

Then two families of fields:

- **Contract**: `value` (`kind`, the type's `name`, the enum's `members`), `declared` and
  `notDeclaredReason`, `secret`, `onlyLocked`, and the nine fields above. A change here
  needs a plugin PR and fails the plugin's checks until it lands. `onlyLocked` is the
  reason the app applies the plugin's value only when it is locked, or null: an admin form
  must not offer an unlocked value there, because the app would ignore it.
- **Presentation**: `title` and `description` in English, `page`, `group`, `platforms`,
  `control` with its choices, `bounds`, `step`, `unit`, `dependsOn`, `internal`, `scope`.
  The plugin takes a change here at its next regeneration; a label changed in the app
  needs no plugin PR, unless it names a choice in `options`, which is contract.

The first nine fields of each setting, in that order and written with two spaces and a
final newline, are byte for byte the plugin's `AppSettingsManifest.json`
(`toLegacyEntries` in the script). Any other change to the schema takes a new number,
and the plugin PR first.

Until the plugin's generator reads this manifest, it still reads the app's TypeScript:
`type Settings`, `defaultValues`, `normalizePluginValue` and `isFiniteNumber` in
`utils/atoms/settings.ts`, `LEGACY_SEERR_SETTINGS` and `readIntegrationBlocks` in
`utils/atoms/settingsOverrides.ts`, `APP_LANGUAGES` in `i18n.ts` and the screen that
offers it (`components/settings/AppLanguageSelector.tsx`), the label keys of
`components/home/HomeHeroCarousel.tsx` and of
`components/settings/CastReceiverSettings.tsx`, and
`packages/expo-screen-orientation.ts` with its `.tv.ts`. Do not move them, and do not reword an `en.json` label that names one of
the four settings' options.
