# Copilot Instructions for Streamyfin

Streamyfin is a Jellyfin client built with Expo and React Native. One codebase ships to
iOS, iPadOS, Android, Apple TV and Android TV, with Chromecast support, offline downloads
and an optional Seerr integration.

[CLAUDE.md](../CLAUDE.md) is the map for every assistant, not only Claude: the stack, the
repository layout, the conventions in `docs/conventions/` and the learned facts in
`.claude/learned-facts/`. [CONTRIBUTING.md](../CONTRIBUTING.md) is the contributor flow.
Read them before suggesting a change. The rules below are the ones most often broken.

## Rules

- Use `bun` for everything: `bun install`, `bun add`, `bun run <script>`, `bunx`. Never
  `npm`, `yarn` or `npx`. The lockfile is `bun.lock`.
- Tests run on Jest: `bun run test:unit`, never bare `bun test`. `bun run test` is the
  full gate, and it rewrites files through Biome's fixers.
- Navigate with `useAppRouter` from `@/hooks/useAppRouter`, never `useRouter` from
  `expo-router`.
- Metro only picks a `.tv.tsx` variant automatically under `EXPO_TV=1`. Branch on
  `Platform.isTV` and require the TV file explicitly.
- Behaviour that is not purely visual reaches phone and TV in the same change. See
  `docs/conventions/tv.md`.
- Add UI strings to `translations/en.json` only. Crowdin generates the other catalogues.
- Load server-hosted images through `ItemImage` from `@/components/common/ItemImage`, or
  `Image` from `@/components/common/ServerImage` for a URL you already have, not
  `expo-image`.
- Put shared or tunable values in `constants/`.
- Read the signed-in API and user from `apiAtom` and `userAtom` in `utils/atoms/api.ts`.
- Use Conventional Commits for commits and PR titles, such as `fix(player): ...`.

## Reviewing

To review a pull request or a branch, follow
[.claude/skills/review-pr/SKILL.md](../.claude/skills/review-pr/SKILL.md).
