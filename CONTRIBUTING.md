# Contributing to Streamyfin

Ask questions and get support on [Discord](https://discord.streamyfin.app). For security
reports, follow the [security policy](SECURITY.md).

## Before you start

- Search the [issues](https://github.com/streamyfin/streamyfin/issues) first. Add evidence
  to an existing bug or react to an existing feature request. For a new report, use the
  appropriate [issue form](https://github.com/streamyfin/streamyfin/issues/new/choose).
- For bugs, give steps to reproduce, expected and actual results, device model, OS,
  Streamyfin and Jellyfin versions, and relevant logs or screenshots. Redact tokens,
  credentials, usernames and private server URLs before sharing evidence.
- For feature requests, describe the use case, who would benefit and how.
- Discuss major changes or new features in a GitHub issue or on Discord before
  implementation. Either is sufficient. If you discuss the change on Discord,
  summarize the relevant decisions in the PR.
- Submit translations through [Crowdin](https://crowdin.com/project/streamyfin).
  For source UI text, edit only [translations/en.json](translations/en.json).

## Setup

Fork the repository and clone your fork. In the clone, add the upstream remote once.
Fetch it and create your branch from the latest upstream `develop`:

```bash
git remote add upstream https://github.com/streamyfin/streamyfin.git
git fetch upstream
git switch -c fix/my-change upstream/develop
```

For Expo SDK 58 and lint-staged 17.6.0, we recommend Node 22.22.1 or later on the
Node 22 line. Use [Bun](https://bun.sh) for dependencies and scripts. Install Python
3.11 or later for the E2E bench's own tests. Use Xcode on macOS for iOS or Apple TV,
or Android Studio for Android or Android TV. The [Biome](https://biomejs.dev) editor
extension shows lint and formatting feedback as you work.

Run `bun install`, then choose a native Expo development build. Both prebuild scripts
run `expo prebuild --clean`, which regenerates the native directories. Run the matching
prebuild again when switching between mobile and TV.

| Target | Prebuild | Build and run |
| --- | --- | --- |
| Mobile | `bun run prebuild` | `bun run ios` or `bun run android` |
| TV | `bun run prebuild:tv` | `bun run ios:tv` or `bun run android:tv` |

If an iOS build fails with `missing Metal Toolchain`, run
`bun run ios:install-metal-toolchain` once.

## While you work

- For a bug fix, add a regression test that fails on the reported behaviour and passes
  with the fix. See the [testing conventions](docs/conventions/testing.md).
- Put shared or tunable values in `constants/` following the
  [constants conventions](docs/conventions/constants.md).
- Use `useAppRouter` for navigation so offline mode survives route changes.
- Ship nonvisual behaviour changes on phone and TV in the same PR. Metro resolves
  `.tv.tsx` automatically only under `EXPO_TV=1`. Branch on `Platform.isTV` and
  require the TV file explicitly. See the [TV conventions](docs/conventions/tv.md).
- Update the [architecture map](CLAUDE.md) in the same PR when adding a tab group,
  native module, provider or top-level directory.

## Pull Request Guidelines

Run both checks before opening a PR:

```bash
bun run test
bun run check
```

`bun run test` runs type checking, unit tests, the E2E bench's own tests, lint,
formatting, the i18n key check and Expo Doctor. The lint and format steps can rewrite
your worktree. Inspect the diff afterward. `bun run check` is the read-only Biome check.
Review Expo Doctor's output even though it is non-blocking in CI.

To have an AI assistant review your branch before you open the PR, ask it to review the
current branch. The read-only `review-pr` skill in `.claude/skills/review-pr/` drives that
review, and [AGENTS.md](AGENTS.md) points tools that do not read skills at it.

- Push your branch to your fork and open a focused PR against upstream `develop`.
  Use [Conventional Commits](https://www.conventionalcommits.org) for commits and the
  PR title, for example `fix(player): keep the resume point when exiting`.
- Fill in every section of the [PR template](.github/pull_request_template.md).
  Explain what changed and why, link related issues (`Fixes #123`), and give numbered
  testing steps with expected results. Write N/A for inapplicable sections and check
  only items you verified. Redact secrets from the diff, logs, screenshots and recordings.
- Include before-and-after screenshots for iOS and Android UI changes. Include a
  recording for animated changes. Test hardware-dependent behaviour such as volume
  buttons, Chromecast or TV remotes on a physical device. For playback or reporting
  changes, run the scenario and verify what the Jellyfin server recorded in its logs.
- The [Jellyfin plugin](https://github.com/streamyfin/jellyfin-plugin-streamyfin)
  mirrors settings that server admins can set or lock. Adding, removing or renaming
  a mirrored setting, changing its default or changing its available values triggers
  a parity check. Review its PR comment. If the plugin needs an update, the PR gets
  the `🧩 needs plugin PR` label and a maintainer opens the companion PR.

### If you used AI

Uncomment the AI badge near the top of the PR template and describe how you used AI,
including help with code, documentation, or text in PR discussions and replies. Minor
autocomplete and keyword suggestions are exempt.

Personally test any feature or fix you used AI to implement on **all target platforms**.
Maintainers close untested AI-generated implementations. For documentation-only changes,
verify the affected material, such as commands or links, and report what you checked.

## After you open the PR

Follow up on CI and review comments. Reproduce failing checks locally and say in the PR
if they also fail on `develop`. See the [operational checklist](docs/conventions/contributing-flow.md)
for branch, testing and review details.

## License

By contributing you agree that your contribution is licensed under the
[MPL-2.0](LICENSE.txt), like the rest of the project.
