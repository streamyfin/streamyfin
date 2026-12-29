# Purple

Purple says something: a state, or a thing to press. Everything else is white or grey.
This is for phones and tablets. A TV has no purple accent, see [tv.md](tv.md).

## When

- **A state**: on, selected, playing, progress, watched, downloaded, the server you are on.
- **A thing to press**: a button, a link.

Use it sparingly. An icon on every row of a menu says nothing in purple, even though each
row can be pressed: menu icons are white and outlined. Subtitles, placeholders and counts
are grey.

Two fades are decoration and stay purple on purpose: the account card in the settings
(`SettingsHero`) and the studio cards of Seerr (`GenericSlideCard`).

## Which

There are two purples. Dark is for shapes, light is for text.

| | Dark, the primary | Light |
| --- | --- | --- |
| Constant | `Colors.primary` | `Colors.primaryLightRGB` |
| Class | `purple-600` | `purple-400` |
| For | Buttons, switches, selected chips, checkmarks, progress bars, badges, filled icons that are on | Links, text that shows a state, thin icons beside that text |

The reason is contrast. White on the dark one is about 5.4 to 1, on the light one only 2.6,
so a button is dark. As small text on black the dark one is about 3.9 to 1, under the 4.5
that text needs, and the light one is 7.9.

The selected tab is the exception: the tab bar takes one colour for its icon and its label,
and that is the primary.

A see-through tint of either, like `bg-purple-600/20` behind a tag, is fine. A third purple
is not: `constants/purple.test.ts` looks for Tailwind's other purples in `app/` and
`components/`, as a class, hex or `rgb()`. It can't know every purple, so review for the rest.
