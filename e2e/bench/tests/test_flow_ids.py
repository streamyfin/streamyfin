"""Every id a Maestro flow selects by is one the app sets: a renamed testID fails here, in seconds,
and not at night on an emulator."""

import re
import unittest
from pathlib import Path

from suites.playback import run

REPO = Path(__file__).resolve().parents[3]
FLOWS = sorted((REPO / "e2e" / "suites").glob("*/flows/*.yml"))
# `utils` for the keys and the page names of the settings, which their ids are built from.
APP_FOLDERS = ("app", "components", "modules", "utils")
APP_SUFFIXES = {".tsx", ".ts", ".kt"}
# Ids the app builds from a value, with the template that builds them; the longest prefix first.
BUILT_IDS = {"tv-poster-": "`tv-poster-${", "setting-page-": "`page-${", "setting-": "`setting-${", "choice-": "`choice-${", "tv-nav-": "`tv-nav-${"}
# Set by the system: the back button of an iOS navigation bar.
SYSTEM_IDS = {"BackButton"}
# `id:` in a selector, `TARGET:` in what a flow hands the focus flows of suites/tv.
ID_LINE = re.compile(r"""^\s*(?:-\s+)?(?:id|TARGET):\s*(?:"([^"]+)"|'([^']+)'|(\S+))\s*(?:#.*)?$""", re.MULTILINE)
VARIABLE = re.compile(r"\$\{[^}]+\}")


def flow_ids(text: str) -> set[str]:
    return {next(group for group in match if group) for match in ID_LINE.findall(text)}


def app_sources() -> str:
    """The shipped sources: a testID that only a test or a double sets is not in the app."""
    texts = []
    for folder in APP_FOLDERS:
        for path in (REPO / folder).rglob("*"):
            parts = path.relative_to(REPO).parts
            if path.suffix not in APP_SUFFIXES or "node_modules" in parts or "build" in parts or "test" in parts or "-test." in path.name or ".test." in path.name:
                continue
            texts.append(path.read_text(errors="replace"))
    return "\n".join(texts)


def is_set(identifier: str, sources: str) -> bool:
    identifier = identifier.removesuffix(".*")
    if any(f"{quote}{identifier}{quote}" in sources for quote in "\"'"):
        return True
    prefix = next((prefix for prefix in BUILT_IDS if identifier.startswith(prefix)), None)
    if prefix is None or BUILT_IDS[prefix] not in sources:
        return False
    value = identifier.removeprefix(prefix)
    # The value is a key, a quoted name or a route's; a flow that takes it from its caller, or any of them, says none.
    return not value or "${" in value or re.search(rf"""["'(]{re.escape(value)}["')]|\b{re.escape(value)}\??:""", sources) is not None


class FlowIdTests(unittest.TestCase):
    def test_reads_the_ids_of_a_flow(self):
        text = '- tapOn:\n    id: "login-connect"\n- assertVisible:\n    id: intro-done # last\n- tapOn:\n    id: "${TARGET}"\n- runFlow: grid.yml\n'
        self.assertEqual(flow_ids(text), {"login-connect", "intro-done", "${TARGET}"})

    def test_reads_the_target_of_a_focus_flow(self):
        self.assertEqual(flow_ids("- runFlow:\n    file: focus-down.yml\n    env:\n      TARGET: tv-nav-home\n"), {"tv-nav-home"})

    def test_an_unknown_id_is_not_set(self):
        sources = "testID='login-connect' testID={`setting-${id}`} videoPlayer: {"
        self.assertTrue(is_set("login-connect", sources))
        self.assertTrue(is_set("setting-videoPlayer", sources))
        self.assertFalse(is_set("login-connec", sources))
        self.assertFalse(is_set("choice-MPV", sources))

    def test_a_built_id_ends_on_a_value_the_app_has(self):
        sources = "`setting-${id}` `page-${page.id}` `tv-nav-${key}` `choice-${label}` nativePlayer: { id: \"video-player\" name='(tv-settings)'"
        for known in ("setting-nativePlayer", "setting-page-video-player", "tv-nav-tv-settings", "tv-nav-.*", "choice-${ENGINE_CHOICE}"):
            with self.subTest(id=known):
                self.assertTrue(is_set(known, sources))
        for unknown in ("setting-nativePlayre", "setting-page-video-plaeyr", "tv-nav-settings"):
            with self.subTest(id=unknown):
                self.assertFalse(is_set(unknown, sources))

    def test_every_id_of_the_flows_is_set_by_the_app(self):
        self.assertTrue(FLOWS)
        sources = app_sources()
        for flow in FLOWS:
            for identifier in sorted(flow_ids(flow.read_text()) - SYSTEM_IDS):
                # A flow that takes the whole id from its caller is checked where it is given.
                fixed = VARIABLE.sub("", identifier)
                if not fixed:
                    continue
                with self.subTest(flow=flow.name, id=identifier):
                    self.assertTrue(is_set(identifier, sources), f"{identifier} is no testID or testTag of the app")

    def test_every_id_the_playback_runner_hands_its_flows_is_set_by_the_app(self):
        sources = app_sources()
        players = [prefix + engine for prefix in run.PLAYER_PREFIXES.values() for engine in run.ENGINE_CHOICES]
        for identifier in [*players, *run.PLAY_BUTTONS.values()]:
            with self.subTest(id=identifier):
                self.assertTrue(is_set(identifier, sources), f"{identifier} is no testID or testTag of the app")
