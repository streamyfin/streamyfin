# Contributing to Streamyfin

Thanks for helping out. Streamyfin ships to phones, tablets, Apple TV and Android TV from one codebase, so a change that looks small usually has four places where it can go wrong. This guide is mostly about catching those before a reviewer has to.

Questions are welcome on [Discord](https://discord.streamyfin.app). If you found a security problem, follow the [security policy](SECURITY.md) and keep it out of public issues.

## Before you start

- Search the [issues](https://github.com/streamyfin/streamyfin/issues) first. If your bug is already there, add what you know to it. If your feature idea is there, react to it. Otherwise open a new report with the right [issue form](https://github.com/streamyfin/streamyfin/issues/new/choose).
- A good bug report lets someone else reproduce it without asking you questions. Include the steps, what you expected and what happened, your device model and OS, the Streamyfin and Jellyfin versions, and any logs or screenshots that help. Take out tokens, credentials, usernames and private server URLs before you share anything.
- A good feature request says what you want to do, who else would want it, and how it would help them.
- For anything bigger than a bug fix, talk to us before you write the code. A GitHub issue or a chat on Discord both work. A design discussion after the code is finished is one nobody enjoys. If the conversation happens on Discord, sum up the decisions in your PR so reviewers don't have to go looking for them.
- Translations go through [Crowdin](https://crowdin.com/project/streamyfin). If you add or change UI text in the source, edit only [translations/en.json](translations/en.json).

## Setup

Fork the repository and clone your fork. Add the upstream remote once, then fetch it and branch from the latest upstream `develop`:

```bash
git remote add upstream https://github.com/streamyfin/streamyfin.git
git fetch upstream
git switch -c fix/my-change upstream/develop
```

You'll need Node 22 or later and [Bun](https://bun.sh) for dependencies and scripts. Use Bun only, never npm, yarn or npx: the lockfile is `bun.lock`, and CI checks it against `package.json`. Python 3.11 or later runs the E2E bench's own tests. For native builds, use Xcode on macOS for iOS or Apple TV, and Android Studio for Android or Android TV. The [Biome](https://biomejs.dev) editor extension shows lint and formatting problems while you type, which saves a round trip later.

Run `bun install`, then pick a native Expo development build. Both prebuild scripts run `expo prebuild --clean`, which regenerates the native directories, so run the matching prebuild again whenever you switch between mobile and TV.

| Target | Prebuild | Build and run |
| --- | --- | --- |
| Mobile | `bun run prebuild` | `bun run ios` or `bun run android` |
| TV | `bun run prebuild:tv` | `bun run ios:tv` or `bun run android:tv` |

If an iOS build fails with `missing Metal Toolchain`, run `bun run ios:install-metal-toolchain` once.

## While you work

A few habits catch most review comments before they are written:

- A bug fix comes with a regression test that fails on the reported behaviour and passes with your fix. The [testing conventions](docs/conventions/testing.md) explain how we write them.
- Shared or tunable values belong in `constants/`. The [constants conventions](docs/conventions/constants.md) say where.
- Navigate with `useAppRouter` so offline mode survives route changes.
- A behaviour change that isn't purely visual should reach phone and TV in the same PR. Metro only resolves `.tv.tsx` files on its own under `EXPO_TV=1`, so branch on `Platform.isTV` and require the TV file explicitly. The [TV conventions](docs/conventions/tv.md) cover this and the focus rules, which are easy to break without noticing.
- If you add a tab group, native module, provider or top-level directory, update the [architecture map](CLAUDE.md) in the same PR. Everyone reads it first, so it has to match the code.

## Pull request guidelines

Run both checks before you open a PR:

```bash
bun run test
bun run check
```

`bun run test` runs type checking, unit tests, the E2E bench's own tests, lint, formatting, the i18n key check and Expo Doctor. The lint and format steps can rewrite files in your worktree, so look at the diff afterward. `bun run check` is the read-only Biome check. Expo Doctor doesn't block CI, but read what it says anyway.

If you'd like an AI assistant to look over your branch first, ask it to review the current branch. The read-only `review-pr` skill in `.claude/skills/review-pr/` drives that review, and [AGENTS.md](AGENTS.md) points tools that don't read skills at it.

You can also run the [CodeRabbit CLI](https://docs.coderabbit.ai/cli) locally before you push. It uses this repo's `.coderabbit.yaml` and catches many of the same issues that the CodeRabbit bot on GitHub will flag as soon as you open the PR anyway, so you can fix them in one pass instead of waiting for review rounds:

```bash
curl -fsSL https://cli.coderabbit.ai/install.sh | sh  # or: brew install coderabbit
coderabbit auth login                                 # once
git fetch upstream &&
  base=$(git merge-base HEAD upstream/develop) &&
  coderabbit review --base-commit "$base"
```

Windows users can install it from PowerShell with `irm https://cli.coderabbit.ai/install.ps1 | iex`.

When you're ready:

- Push your branch to your fork and open a focused PR against upstream `develop`. Use [Conventional Commits](https://www.conventionalcommits.org) for the commits and the PR title, for example `fix(player): keep the resume point when exiting`.
- Fill in every section of the [PR template](.github/pull_request_template.md). Say what changed and why, link related issues (`Fixes #123`), and give numbered testing steps with expected results, so a reviewer can follow them without asking you anything. Write N/A where a section really doesn't apply, and tick a checklist box only if it's true. An unticked "verified on all platforms" tells us something useful. A ticked one that isn't true doesn't. Redact secrets from the diff, logs, screenshots and recordings.
- UI changes need before-and-after screenshots for each device whose screen changed (iOS and Android phones, tablets and TVs), and a recording for anything animated.
- A simulator shows that the code path runs, but not how hardware behaves. Test things like volume buttons, Chromecast and TV remotes on a physical device. For playback or reporting changes, run the scenario and then read the Jellyfin server logs, because what the server recorded is the ground truth.
- The [Jellyfin plugin](https://github.com/streamyfin/jellyfin-plugin-streamyfin) mirrors settings that server admins can set or lock. If your PR adds, removes or renames one of those settings, or changes its default or its available values, a parity check comments on the PR. Read that comment. If the plugin needs the same change, the PR gets the `🧩 needs plugin PR` label and a maintainer opens the companion PR, so you don't have to.

### If you used AI

AI-assisted contributions are welcome, and we only ask that you say so. Uncomment the AI badge near the top of the PR template. That covers help with code, documentation, or text in PR discussions and replies. Minor autocomplete and keyword suggestions don't count.

You must personally test any feature or fix you used AI to implement on all target platforms. Maintainers close untested AI-generated implementations, because reviewing them costs more than writing the change would have. For documentation-only changes, check the material you touched, such as commands or links, and tell us what you checked.

## After you open the PR

Keep an eye on CI and review comments, and answer both. A red job is something to investigate, so reproduce it locally. If it also fails on `develop`, say so in the PR and the next person won't repeat the detour. The [operational checklist](docs/conventions/contributing-flow.md) has the details on branches, testing and review.

## License

By contributing you agree that your contribution is licensed under the [MPL-2.0](LICENSE.txt), like the rest of the project.
