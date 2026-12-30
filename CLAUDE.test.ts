import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// CLAUDE.md is loaded into an assistant's context on every session, so a stale
// line there is worse than no line: it is a confident wrong answer. These tests
// pin the two lists that drift the fastest, in both directions, so adding or
// removing a module or a tab group fails here until the file is updated.

const root = __dirname;
const claudeMd = readFileSync(join(root, "CLAUDE.md"), "utf8");

const directories = (path: string) =>
  readdirSync(join(root, path), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

const backtickedTokens = (text: string) =>
  [...text.matchAll(/`([^`]+)`/g)].map((match) => match[1]);

/**
 * Backticked names in the sentence that starts with `heading`, keeping only the
 * tokens that look like the thing being listed. The sentence ends at the next
 * bullet or blank line, so a neighbouring rule cannot leak into the list.
 */
const documentedNames = (heading: string, shape: RegExp) => {
  const sentence = claudeMd.split(heading)[1]?.split(/\n\s*\n|\n- /)[0] ?? "";
  return backtickedTokens(sentence).filter((name) => shape.test(name));
};

const MODULE_NAME = /^[a-z][a-z-]*$/;
const TAB_GROUP = /^\([a-z-]+\)$/;

const missing = (expected: string[], present: string[]) =>
  expected.filter((name) => !present.includes(name));

const exists = (path: string, base = root) => existsSync(join(base, path));

/** The body under `## <heading>`, up to the next `## ` heading. */
const section = (text: string, heading: string) =>
  text.split(`## ${heading}`)[1]?.split("\n## ")[0] ?? "";

/**
 * The `## ` blocks of lenses.md, each parsed once: the `Fires on:` and `Read:`
 * paragraphs' backticked tokens and the `Sections:` items.
 */
const parseLenses = (text: string) =>
  text
    .split(/\n(?=## )/)
    .filter((block) => block.startsWith("## "))
    .map((block) => {
      const paragraphs = block.split(/\n[ \t]*\n/);
      return {
        name: block.split("\n", 1)[0].replace(/^## /, "").trim(),
        fires: paragraphs
          .filter((paragraph) => paragraph.startsWith("Fires on:"))
          .flatMap(backtickedTokens),
        read: paragraphs
          .filter((paragraph) => paragraph.startsWith("Read:"))
          .flatMap(backtickedTokens),
        hasRead: paragraphs.some((paragraph) => paragraph.startsWith("Read:")),
        sections: (
          block.split("\n").find((line) => line.startsWith("Sections:")) ?? ""
        )
          .slice("Sections:".length)
          .split(",")
          .map((name) => name.trim())
          .filter((name) => name.length > 0),
      };
    });

const learnedFacts = section(claudeMd, "Learned facts");

/** The category headings of the learned-facts index, without their colon. */
const learnedFactsCategories = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z][A-Za-z0-9 &/-]+:$/.test(line))
    .map((line) => line.slice(0, -1));

const REPO_FILE =
  /\.(md|ts|tsx|js|jsx|mjs|json|lock|ya?ml|patch|txt|grit|sh|swift|kt)$/;

// A backticked token only counts as a repo path when its first segment is a
// real top-level entry (or `references`, which resolves inside the skill dir).
const topLevelEntries = new Set(
  readdirSync(root).filter((name) => name !== "node_modules"),
);

/**
 * The normalized repo path a backticked token names, or undefined: globs,
 * placeholders, phrases and URLs are not paths. A token that looks like a file
 * always counts, so a deleted top-level directory fails instead of going
 * unnoticed. `requireKnownRoot` is for prose, where remote names like
 * `streamyfin/streamyfin` and platform labels like `iOS/iPadOS` must not count.
 */
const literalRepoPath = (token: string, { requireKnownRoot = false } = {}) => {
  if (/[ *<]/.test(token) || token.includes("://")) return undefined;
  const path = token.split("#")[0].replace(/\/+$/, "");
  if (!path) return undefined;
  if (REPO_FILE.test(path)) return path;
  if (token.includes("/")) {
    if (!requireKnownRoot) return path;
    const first = path.split("/")[0];
    return first === "references" || topLevelEntries.has(first)
      ? path
      : undefined;
  }
  return undefined;
};

/**
 * The items of the YAML list under `key:`, up to the first line that is not
 * one.
 */
const listUnder = (text: string, key: string) => {
  const lines = text.split("\n");
  const start = lines.findIndex((line) => line.trim() === `${key}:`);
  const items: string[] = [];
  for (const line of start < 0 ? [] : lines.slice(start + 1)) {
    if (!line.trim()) continue;
    const item = line.match(/^\s*- (["']?)(.+)\1\s*$/);
    if (!item) break;
    items.push(item[2]);
  }
  return items;
};

const withoutFences = (text: string) => text.replace(/```[\s\S]*?```/g, "");

const githubSlug = (heading: string) =>
  heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .replace(/ /g, "-");

describe("CLAUDE.md stays true", () => {
  // Shared music routes mount closed sheets even when TV hides the opener.
  test("the root stack keeps the bottom sheet context on TV", () => {
    const layout = readFileSync(join(root, "app/_layout.tsx"), "utf8");
    expect(layout.match(/<\w*BottomSheetModalProvider>/)?.[0]).toBe(
      "<BottomSheetModalProvider>",
    );
    expect(claudeMd).toContain("BottomSheetModalProvider  all platforms");
  });

  const modules = directories("modules");
  const documentedModules = documentedNames("**Native modules**", MODULE_NAME);

  test("every native module is documented", () => {
    // A non-empty list here names the modules to add to the "Native modules"
    // paragraph of CLAUDE.md.
    expect(missing(modules, documentedModules)).toEqual([]);
  });

  test("no documented native module has been removed", () => {
    // A non-empty list here names modules CLAUDE.md still advertises but that
    // no longer exist under modules/.
    expect(missing(documentedModules, modules)).toEqual([]);
  });

  // The combined groups hold routes shared by several tabs; they are described
  // in their own sentence rather than listed as tabs.
  const tabs = directories("app/(auth)/(tabs)").filter(
    (name) => name.startsWith("(") && !name.includes(","),
  );
  const documentedTabs = documentedNames("Tab groups:", TAB_GROUP);

  test("every tab group is documented", () => {
    expect(missing(tabs, documentedTabs)).toEqual([]);
  });

  test("no documented tab group has been removed", () => {
    expect(missing(documentedTabs, tabs)).toEqual([]);
  });

  test("every convention document is indexed", () => {
    // The reverse of the link check: a new docs/conventions/ file that nobody
    // added a row for would otherwise stay invisible to whoever reads CLAUDE.md.
    // Scoped to the Conventions table on purpose: a passing mention elsewhere in
    // the file is not an index entry.
    const table = section(claudeMd, "Conventions");
    const indexed = [
      ...table.matchAll(/\]\((docs\/conventions\/[^)]+\.md)\)/g),
    ].map((match) => match[1]);
    const documents = readdirSync(join(root, "docs/conventions"))
      .filter((name) => name.endsWith(".md"))
      .map((name) => `docs/conventions/${name}`);
    expect(documents.filter((path) => !indexed.includes(path))).toEqual([]);
  });

  // A file with no index line is never found, and an index line with no file
  // sends the reader to a fact that is gone.
  const indexedFacts = [...learnedFacts.matchAll(/^- `([a-z0-9-]+)`/gm)].map(
    (match) => match[1],
  );
  const factFiles = readdirSync(join(root, ".claude/learned-facts"))
    .filter((name) => name.endsWith(".md"))
    .map((name) => name.slice(0, -".md".length));

  test("every learned fact is indexed", () => {
    expect(missing(factFiles, indexedFacts)).toEqual([]);
  });

  test("no indexed learned fact is missing its file", () => {
    expect(missing(indexedFacts, factFiles)).toEqual([]);
  });

  // A path named in a pattern sends the reader to the code it describes: one
  // that moved or was deleted (the old music player's, among them) misleads.
  test("every repo path the key patterns name exists", () => {
    const patterns = withoutFences(section(claudeMd, "Key patterns"));
    const paths = backtickedTokens(patterns)
      .map((token) => literalRepoPath(token, { requireKnownRoot: true }))
      .filter((path): path is string => path !== undefined);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => !exists(path))).toEqual([]);
  });

  test("every convention document referenced exists", () => {
    const links = [...claudeMd.matchAll(/\]\((docs\/[^)]+\.md)\)/g)].map(
      (match) => match[1],
    );
    const broken = links.filter((path) => {
      try {
        readFileSync(join(root, path), "utf8");
        return false;
      } catch {
        return true;
      }
    });
    expect(broken).toEqual([]);
  });
});

describe("the review-pr skill stays true", () => {
  // Assistants read this skill on every review; a stale reference sends them to
  // a file that is gone.
  const skillDir = join(root, ".claude/skills/review-pr");
  const skillMd = readFileSync(join(skillDir, "SKILL.md"), "utf8");
  const lensesMd = readFileSync(join(skillDir, "references/lenses.md"), "utf8");
  const lenses = parseLenses(lensesMd);

  test("every path and learned fact a lens reads exists", () => {
    expect(lenses.length).toBeGreaterThan(0);
    for (const lens of lenses) {
      expect(lens.hasRead).toBe(true);
    }
    const tokens = lenses.flatMap((lens) => lens.read);
    expect(tokens.length).toBeGreaterThan(0);
    const broken = tokens.filter((token) =>
      token.includes("/") || token.includes(".")
        ? !exists(token.replace(/\/$/, ""))
        : !exists(`.claude/learned-facts/${token}.md`),
    );
    expect(broken).toEqual([]);
  });

  test("every literal path in a lens trigger exists", () => {
    const paths = lenses
      .flatMap((lens) => lens.fires)
      .map((token) => literalRepoPath(token))
      .filter((path): path is string => path !== undefined);
    expect(paths.length).toBeGreaterThan(0);
    expect(paths.filter((path) => !exists(path))).toEqual([]);
  });

  // reflect.md has a new category added to the index and to a lens: one
  // named for a platform starts lowercase.
  test("reads a learned-facts category whose name starts lowercase", () => {
    expect(
      learnedFactsCategories("Navigation:\n- `a` | b\niOS audio:\n- `c` | d"),
    ).toEqual(["Navigation", "iOS audio"]);
  });

  test("every learned-facts section a lens names is in CLAUDE.md", () => {
    const sections: string[] = [];
    for (const lens of lenses) {
      if (lens.name === "Baseline") continue;
      // Every non-Baseline lens names the learned-facts sections it scans.
      expect(lens.sections.length).toBeGreaterThan(0);
      sections.push(...lens.sections);
    }
    expect(sections.length).toBeGreaterThan(0);
    const present = learnedFactsCategories(learnedFacts);
    expect(present.length).toBeGreaterThan(0);
    expect(missing(sections, present)).toEqual([]);
    expect(missing(present, sections)).toEqual([]);
  });

  test("every repo path SKILL.md names exists", () => {
    const prose = withoutFences(skillMd);
    const paths = backtickedTokens(prose)
      .map((token) => literalRepoPath(token, { requireKnownRoot: true }))
      .filter((path): path is string => path !== undefined);
    expect(paths.length).toBeGreaterThan(0);
    const broken = paths.filter((path) =>
      path.startsWith("references/") ? !exists(path, skillDir) : !exists(path),
    );
    expect(broken).toEqual([]);
  });

  test("every script SKILL.md runs exists", () => {
    // Only the runnable block inside ## Checks counts: prose warnings about
    // legs that rewrite files must not match.
    const runnable = [
      ...section(skillMd, "Checks").matchAll(/```bash([\s\S]*?)```/g),
    ]
      .map((match) => match[1])
      .join("\n");
    expect(runnable.length).toBeGreaterThan(0);

    const scriptNames = [...runnable.matchAll(/bun run ([\w:-]+)/g)].map(
      (match) => match[1],
    );
    expect(scriptNames.length).toBeGreaterThan(0);
    const packageJson = JSON.parse(
      readFileSync(join(root, "package.json"), "utf8"),
    ) as { scripts: Record<string, string> };
    expect(missing(scriptNames, Object.keys(packageJson.scripts))).toEqual([]);

    // Every leg the skill runs is a leg CI runs too.
    const linting = readFileSync(
      join(root, ".github/workflows/linting.yml"),
      "utf8",
    );
    const matrixCommands = listUnder(linting, "command");
    expect(matrixCommands.length).toBeGreaterThan(0);
    const sharedJobCommands = [
      ...linting.matchAll(/^ +run: bun run ([\w:-]+)$/gm),
    ].map((match) => match[1]);
    expect(
      missing(scriptNames, [...matrixCommands, ...sharedJobCommands]),
    ).toEqual([]);

    const scriptPaths = [
      ...runnable.matchAll(/(?:bun|bash) (scripts\/[\w./-]+)/g),
    ].map((match) => match[1]);
    expect(scriptPaths.length).toBeGreaterThan(0);
    expect(scriptPaths.filter((path) => !exists(path))).toEqual([]);
  });
});

describe("agent and contributor doc links resolve", () => {
  const docs = [
    "AGENTS.md",
    "GEMINI.md",
    // README links into CONTRIBUTING.md by anchor; a renamed heading breaks it.
    "README.md",
    ".github/copilot-instructions.md",
    ".claude/agents/tv-validator.md",
    "CONTRIBUTING.md",
    ".claude/skills/pr-screenshots/SKILL.md",
    ".claude/skills/review-pr/SKILL.md",
    ".claude/skills/review-pr/references/lenses.md",
  ];

  test("relative links and internal anchors resolve", () => {
    // File contents and their heading slugs, cached by resolved path so a doc
    // linked from several files is read and parsed once.
    const fileCache = new Map<string, string>();
    const slugCache = new Map<string, Set<string>>();
    const readCached = (path: string) => {
      let text = fileCache.get(path);
      if (text === undefined) {
        text = readFileSync(path, "utf8");
        fileCache.set(path, text);
      }
      return text;
    };
    const slugsOf = (path: string) => {
      let slugs = slugCache.get(path);
      if (slugs === undefined) {
        slugs = new Set(
          [...readCached(path).matchAll(/^#{1,6} (.+)$/gm)].map((match) =>
            githubSlug(match[1]),
          ),
        );
        slugCache.set(path, slugs);
      }
      return slugs;
    };

    const broken: string[] = [];
    let linkCount = 0;
    for (const doc of docs) {
      const filePath = join(root, doc);
      const text = withoutFences(readCached(filePath));
      const links = [...text.matchAll(/\]\(([^)]+)\)/g)].map(
        (match) => match[1],
      );
      // GEMINI.md imports AGENTS.md with an @path directive, not a link.
      links.push(
        ...[...text.matchAll(/^@(\.?\/?[^\s]+)$/gm)].map((match) => match[1]),
      );
      linkCount += links.length;
      for (const target of links) {
        if (/^(https?:|mailto:)/.test(target)) continue;
        const [filePart, anchor] = target.split("#");
        const resolved =
          filePart === "" ? filePath : resolve(dirname(filePath), filePart);
        if (!existsSync(resolved)) {
          broken.push(`${doc}: ${target}`);
          continue;
        }
        if (anchor && !slugsOf(resolved).has(anchor)) {
          broken.push(`${doc}: ${target}`);
        }
      }
    }
    expect(linkCount).toBeGreaterThan(0);
    expect(broken).toEqual([]);
  });
});
