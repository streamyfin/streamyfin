import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { NOTIFICATIONS_SETTINGS_ROUTE } from "@/constants/Notifications";
import { pagesFor, SETTINGS_LAYOUT } from "./layout";
import {
  SETTINGS_HOME_ROUTE,
  settingsPageRoute,
  TV_CONFIRM_ROUTE,
  TV_LOGS_ROUTE,
  TV_SETTING_CHOICE_ROUTE,
  TV_SETTINGS_SEARCH_ROUTE,
  tvSettingsPageRoute,
} from "./routes";

const ROOT = join(__dirname, "..", "..");
const APP = join(ROOT, "app");
const SOURCES = [
  "app",
  "components",
  "constants",
  "hooks",
  "providers",
  "utils",
];

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      // A hidden folder holds no source. The lint specs write their probes in
      // components/tv/.lint-probe-* and remove them while this scan, in another
      // worker, may be reading them: the suite failed on ENOENT.
      return entry.name.startsWith(".") ? [] : walk(path);
    }
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });

const isGroup = (segment: string) => /^\(.*\)$/.test(segment);

/** The URL Expo Router serves a screen file at, groups and `index` dropped. */
const urlOfFile = (file: string): string | null => {
  const path = relative(APP, file).replace(
    /(\.(tv|ios|android|web))?\.tsx?$/,
    "",
  );
  const segments = path.split(sep);
  const name = segments[segments.length - 1];
  if (name.startsWith("_") || name.startsWith("+") || /\.test$/.test(name)) {
    return null;
  }
  return `/${segments.filter((s) => !isGroup(s) && s !== "index").join("/")}`;
};

const SCREENS = new Set(
  walk(APP)
    .map(urlOfFile)
    .filter((url): url is string => url !== null),
);

/**
 * A link Expo Router can open: its URL is a screen's, and the groups it names,
 * if any, are folders on the way to that screen.
 */
const opens = (href: string): boolean => {
  const url = `/${href
    .split("/")
    .filter((s) => s && !isGroup(s))
    .join("/")}`;
  if (!SCREENS.has(url)) return false;
  if (!href.split("/").some(isGroup)) return true;
  const path = join(APP, href);
  return [".tsx", "/index.tsx", "/_layout.tsx"].some((end) =>
    existsSync(`${path}${end}`),
  );
};

/** Every literal link to a settings screen in the app's code, by file. */
const SETTINGS_LINK =
  /["'`](\/(?:\([^)/]+\)\/)*(?:settings|\(tv-settings\))(?:\/[^"'`$]*)?)["'`]/g;
const linksIn = (file: string) =>
  [...readFileSync(file, "utf8").matchAll(SETTINGS_LINK)].map((m) => m[1]);
const LINKS = SOURCES.flatMap((dir) => walk(join(ROOT, dir)))
  // A declaration file names a server's API, not a screen (Seerr's own /settings).
  .filter((file) => !/\.(test|perf-test|d)\.tsx?$/.test(file))
  .flatMap((file) =>
    linksIn(file).map((href) => [relative(ROOT, file), href] as const),
  );

describe("the links to the settings", () => {
  // The links of the plan's contract (2.1): each must still arrive somewhere.
  it.each([
    ["components/IntroSheet.tsx", SETTINGS_HOME_ROUTE],
    ["hooks/useWebsockets.ts", SETTINGS_HOME_ROUTE],
    ["hooks/useWebsockets.ts", "/(auth)/(tabs)/(tv-settings)"],
    ["constants/Notifications.ts", NOTIFICATIONS_SETTINGS_ROUTE],
    [
      "app/(auth)/(tabs)/(more)/watchlists/index.tsx",
      settingsPageRoute("integrations"),
    ],
    ["components/more/MoreMenu.tsx", "/(auth)/(tabs)/(more)/settings"],
  ])("%s links to %s, a screen that exists", (file, href) => {
    expect(linksIn(join(ROOT, file))).toContain(href);
    expect([href, opens(href)]).toEqual([href, true]);
  });

  it("finds the links it checks", () => {
    expect(LINKS.length).toBeGreaterThanOrEqual(6);
  });

  it.each(LINKS)("%s: %s opens a screen", (_file, href) => {
    expect(opens(href)).toBe(true);
  });

  it.each([
    ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
    SETTINGS_LAYOUT.account,
  ])("the $id page is at /settings/$id", (page) => {
    expect(settingsPageRoute(page.id)).toBe(`/settings/${page.id}`);
    expect(opens(settingsPageRoute(page.id))).toBe(true);
  });

  it.each(["tvos", "androidtv"] as const)(
    "every page of %s opens in the TV's Settings tab",
    (family) => {
      const missing = pagesFor(family)
        .map((page) => tvSettingsPageRoute(page.id))
        .filter((href) => !opens(href));
      expect(missing).toEqual([]);
    },
  );

  // A TV route's URL has no "settings" in it: a page of another tab under the
  // same name would make it ambiguous.
  it("shares no address of the TV's Settings tab with another tab", () => {
    const folder = join(APP, "(auth)", "(tabs)", "(tv-settings)");
    const files = walk(APP);
    const inTab = files.filter((file) => file.startsWith(folder));
    const elsewhere = new Set(
      files.filter((file) => !file.startsWith(folder)).map(urlOfFile),
    );
    const pages = inTab.map(urlOfFile).filter((url) => url && url !== "/");
    expect(pages).toEqual(
      expect.arrayContaining(
        [
          TV_CONFIRM_ROUTE,
          TV_LOGS_ROUTE,
          TV_SETTING_CHOICE_ROUTE,
          TV_SETTINGS_SEARCH_ROUTE,
        ].map((href) => `/${href.split("/").at(-1)}`),
      ),
    );
    expect(pages.filter((url) => elsewhere.has(url))).toEqual([]);
  });

  // #1664's leftover: no layout page leads to it.
  it("keeps no orphan page under the settings", () => {
    const pages = new Set<string>(
      [
        ...SETTINGS_LAYOUT.sections.flatMap((section) => section.pages),
        SETTINGS_LAYOUT.account,
      ].map((page) => settingsPageRoute(page.id)),
    );
    // The screens a settings page opens itself, each named on purpose.
    const opened = new Set(["/settings/logs/viewer"]);
    const orphans = [...SCREENS].filter(
      (url) =>
        url.startsWith("/settings/") && !pages.has(url) && !opened.has(url),
    );
    expect(orphans).toEqual([]);
  });
});
