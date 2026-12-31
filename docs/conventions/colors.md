# Colors

New code takes its colors from the palette, `Colors` in `constants/Colors.ts`. The same
tokens are Tailwind classes under kebab-case names: `Colors.foregroundMuted` is
`text-foreground-muted`.

```typescript
import { Colors } from "@/constants/Colors";

<View style={{ backgroundColor: Colors.surface }} />
<View className='bg-surface' />
```

`tailwind.config.js` cannot import TypeScript, so it repeats the values. Change a color
in both files. `constants/Colors.test.ts` fails when they differ. After editing
`tailwind.config.js`, restart Metro with `--clear` and run `bunx jest --clearCache`, or
the old classes stay in their caches.

Never build a class name at runtime. Tailwind generates only the classes it can read
whole in the source, so `bg-${token}` renders nothing, with no error. Choose between
whole names, or use a style:

```typescript
<View className={selected ? "bg-surface-high" : "bg-surface"} />
<View style={{ backgroundColor: color }} />
```

## Purple

Purple says something: a state, or a thing to press. Everything else is white or grey.
This is for phones and tablets. A TV has no purple accent, see [tv.md](tv.md).

- **A state**: on, selected, playing, progress, watched, downloaded, the server you are on.
- **A thing to press**: a button, a link.

Use it sparingly. An icon on every row of a menu says nothing in purple, even though each
row can be pressed: menu icons are white and outlined. Subtitles and counts
are grey.

**Placeholder text must have at least 4.5:1 contrast against the field.** Use
`foregroundMuted` on `black`, `surface` or `surfaceRaised`. On any other fill,
check the contrast; a light one, such as the focused TV row, needs dark ink.

Two fades are decoration and stay purple on purpose: the account card in the settings
(`SettingsHero`) and the studio cards of Seerr (`GenericSlideCard`).

There are two purples. Dark is for shapes, light is for text.

| | Dark | Light |
| --- | --- | --- |
| Token | `primary` | `accent` |
| For | Buttons, switches, selected chips, checkmarks, progress bars, spinners, badges, filled icons that are on | Links, text that shows a state, thin icons beside that text |

The reason is contrast. White on the dark one is about 5.4 to 1, on the light one only 2.6,
so a button is dark. As small text on black the dark one is about 3.9 to 1, under the 4.5
that text needs, and the light one is 7.9.

The selected tab is the exception: the tab bar takes one colour for its icon and its label,
and that is `primary`.

A see-through tint of either, like `primarySubtle` behind a tag, is fine. A third purple
is not: `constants/purple.test.ts` fails on one in `app/` or `components/`. It can't know
every purple, so review for the rest.

## Which token

| Token | Tailwind | Use it for |
| --- | --- | --- |
| `primary` | `bg-primary` | Fills and shapes: primary buttons, selection, progress, switches, spinners, filled icons that are on. Too dark for text |
| `accent` | `text-accent` | Links, text that shows a state, and thin icons beside that text. Not on TV, see [tv.md](tv.md) |
| `foreground` | `text-foreground` | Text and icons on a dark surface |
| `foregroundSoft` | `text-foreground-soft` | Text and icons a step under `foreground`: a TV control without the focus, text over artwork. A border or fill of the same value is `white80` |
| `foregroundMuted` | `text-foreground-muted` | Secondary text, section headers, hints, inactive icons, and placeholder text on the fills named above |
| `foregroundDisabled` | `text-foreground-disabled` | Labels of disabled controls, chevrons, controls that are off, empty state icons. Never text the user has to read |
| `surface` | `bg-surface` | Sheets, cards and panels |
| `surfaceRaised` | `bg-surface-raised` | Rows, inputs and anything sitting on a surface |
| `surfaceHigh` | `bg-surface-high` | A fill on a raised surface: a chip, an avatar, a selected segment |
| `outline` | `border-outline` | Separators and outlines |
| `white` | `text-white`, `bg-white` | Text and icons on a `primary` or danger fill. White fills such as a focused TV button, their borders and glows |
| `black` | `bg-black` | Page background, text on white, shadows |
| `danger`, `dangerLight` | `text-danger`, `text-danger-light` | Errors and destructive actions |
| `dangerDark` | `bg-danger-dark` | A danger fill with white text or an icon on it, such as a red button |
| `success`, `successLight` | `text-success`, `text-success-light` | Success and available states |
| `warning`, `warningLight` | `bg-warning`, `text-warning-light` | Warnings, pending states, ratings |
| `info`, `infoLight` | `text-info`, `text-info-light` | Informational badges, processing states |
| `favorite` | `text-favorite` | The favorite heart |

A `Light` shade is for text and icons on a dark surface, and for the border of a fill in
the main shade.

Translucent colors have tokens too:

- `white05`, `white10`, `white20`, `white30`, `white50`, `white60`, `white80` (`bg-white/10`)
- `black10`, `black30`, `black50`, `black60`, `black80` (`bg-black/60`)
- `primarySubtle`, `dangerSubtle`, `successSubtle`, `warningSubtle`, `infoSubtle`: a tint
  behind text or an icon of the same color (`bg-danger-subtle`)
- `surfaceTranslucent`: the backing of a sheet drawn over a page

## White

`foreground` is a soft white for text and icons on a dark surface. `white` is pure white:
a fill, a border or a glow, and the text and icons on a `primary` or danger fill. The text
on a white fill is `black`.

A `Text` or an icon passed to a purple or red `Button` sets `white` itself.

## Old names

`Colors` still has the names that came before the palette, each at its old value, and
Tailwind still has its other default colors. Existing screens use them. New code must not.
Swap a screen to a token in a PR with before and after images, since most values differ.

| Old name | Token |
| --- | --- |
| `primaryLightRGB`, `text-purple-400` | `accent` |
| `purple-600` | `primary` |
| `text` | `foreground` |
| `background` | `black` for a page, `surface` for a panel |
| `tint` | `white` |
| `icon`, `tabIconDefault` | `foregroundMuted` |
| `live` | `danger` |

## Sheets

A sheet takes its colors from `SheetColors`, which names them by their place in the sheet
(`background`, `group`, `field`, `secondaryText`). Each one is a palette token.

## Contrast

Normal text needs a contrast of 4.5 with its background, by the WCAG formula. Disabled
controls are exempt. `constants/Colors.test.ts` checks these pairs:

| Text | Background |
| --- | --- |
| `foreground`, `foregroundMuted`, `accent` | `black`, `surface`, `surfaceRaised` |
| `white` | `primary`, `dangerDark` |
| `black` | `white` |

`primary` reaches 3.3 on `surface` and `foregroundDisabled` 3.8, so neither is for text.
Lowering the opacity of text lowers its contrast too: pick a token instead.

## Native code

The native player, the Cast sheet and the download Live Activity hold their own copies of
`primary` and `accent`, for the same two jobs. Change a copy together with the palette.

## Types

Never type a color that React Native draws as `string`:

- A prop or helper that ends in a style, an SVG or a gradient takes `ColorValue` from
  `react-native`.
- One that ends in an icon takes `string | OpaqueColorValue`, which is all that
  `@expo/vector-icons` accepts.

`string` stays right for a color that code reads as text: one it parses or appends an
alpha to, saves in settings, or sends to a native player as JSON.

## What stops a literal

The lint rule `biome-plugins/no-color-literal.grit` flags a hex, `rgb()` or named color
and a Tailwind color outside the palette. It warns, and fails nothing. Colors that are data carry a `biome-ignore lint/plugin` comment
with the reason, or sit in a file that `biome.json` leaves out of the rule.

`bun run check`, `bun run lint` and the commit hook print errors only, so a warning never
pushes an error out of the log. To list the warnings:

```bash
bunx biome check . --max-diagnostics none
```

The rule leaves `color` on our `Button` alone, because it takes names such as `purple`.

## When nothing fits

Use the nearest token. Add one only for a job that no token does, with a row in the
table above. Colors that are data, such as the subtitle colors a user picks or the
gradients of the TV server icons, are not palette colors.

## Replacing a literal

A token with the same value is safe to swap in. A token with a different value changes
how the app looks: it goes in a PR with before and after images.
