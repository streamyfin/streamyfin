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
in both files. `constants/Colors.test.ts` fails when they differ. Restart Metro with
`--clear` after editing `tailwind.config.js`, or the old classes stay in its cache.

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
row can be pressed: menu icons are white and outlined. Subtitles, placeholders and counts
are grey.

Two fades are decoration and stay purple on purpose: the account card in the settings
(`SettingsHero`) and the studio cards of Seerr (`GenericSlideCard`).

There are two purples. Dark is for shapes, light is for text.

| | Dark | Light |
| --- | --- | --- |
| Token | `primary` | `accent` |
| For | Buttons, switches, selected chips, checkmarks, progress bars, badges, filled icons that are on | Links, text that shows a state, thin icons beside that text |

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
| `primary` | `bg-primary` | Brand color: primary buttons, selection, progress |
| `primaryDark` | `border-primary-dark` | Borders on a primary fill |
| `accent` | `text-accent` | Lighter brand color for text, icons and switches on a dark surface |
| `foreground` | `text-foreground` | Text and icons |
| `foregroundMuted` | `text-foreground-muted` | Secondary text, section headers, inactive icons |
| `foregroundDisabled` | `text-foreground-disabled` | Disabled and placeholder text, chevrons, controls that are off, empty state icons |
| `surface` | `bg-surface` | Sheets, cards and panels |
| `surfaceRaised` | `bg-surface-raised` | Rows, inputs and anything sitting on a surface |
| `surfaceHigh` | `bg-surface-high` | A fill on a raised surface: a chip, an avatar, a selected segment |
| `outline` | `border-outline` | Separators and outlines |
| `white` | `bg-white` | White fills such as a focused TV button, their borders and glows |
| `black` | `bg-black` | Page background, text on white, shadows |
| `danger`, `dangerLight` | `text-danger`, `text-danger-light` | Errors and destructive actions |
| `dangerDark` | `bg-danger-dark` | A danger fill with white text or an icon on it, such as a red button |
| `success`, `successLight` | `text-success`, `text-success-light` | Success and available states |
| `warning`, `warningLight` | `bg-warning`, `text-warning-light` | Warnings, pending states, ratings |
| `info`, `infoLight` | `text-info`, `text-info-light` | Links, informational badges, processing states |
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

`foreground` and `white` have the same value and different jobs. Text and icons are
`foreground`. A fill, a border or a glow is `white`, and the text on a white fill is
`black`.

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
and a Tailwind color outside the palette. Tailwind has no other colors either: such a
class renders nothing. Colors that are data carry a `biome-ignore lint/plugin` comment
with the reason, or sit in a file that `biome.json` leaves out of the rule.

The rule does not see `color='white'` on an element that has children: our `Button` takes
color names, and the rule cannot tell it from an icon there.

## When nothing fits

Use the nearest token. Add one only for a job that no token does, with a row in the
table above. Colors that are data, such as the subtitle colors a user picks or the
gradients of the TV server icons, are not palette colors.

## Replacing a literal

A token with the same value is safe to swap in. A token with a different value changes
how the app looks: it goes in a PR of its own, with before and after images.
