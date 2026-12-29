import i18n from "i18next";
import { measureFunction } from "reassure";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { buildSearchIndex, searchSettings } from "./search";

// The whole registry, in the app's real i18n. Repeated within a run: one
// index, or one search, is below what the timer can tell apart.
describe("Settings search index Performance", () => {
  test("building the search index of the settings 20 times", async () => {
    await measureFunction(
      () => {
        for (let i = 0; i < 20; i++) buildSearchIndex(i18n.t, "ios");
      },
      { beforeEach: resetPerfRunState },
    );
  });

  test("searching the index of the settings 200 times", async () => {
    const index = buildSearchIndex(i18n.t, "ios");
    await measureFunction(
      () => {
        for (let i = 0; i < 200; i++) searchSettings(index, "subtitle size");
      },
      { beforeEach: resetPerfRunState },
    );
  });
});
