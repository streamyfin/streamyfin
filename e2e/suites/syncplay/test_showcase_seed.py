"""The showcase libraries must be complete, generated once, and never touch the catalog."""

from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest import mock
from urllib.parse import parse_qs, urlsplit
import xml.etree.ElementTree as ET

from suites.syncplay import backend, catalog_seed, seed, setup, showcase_seed

TODAY = datetime(2026, 3, 1, tzinfo=timezone.utc)


def fake_ffmpeg(commands):
    def run(command, check):
        commands.append(command)
        Path(command[-1]).write_bytes(b"generated")

    return run


class ShowcaseFilesTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.commands = []
        patch = mock.patch.object(catalog_seed.subprocess, "run", side_effect=fake_ffmpeg(self.commands))
        patch.start()
        self.addCleanup(patch.stop)

    def test_a_rerun_on_the_same_day_generates_nothing(self):
        self.assertTrue(showcase_seed.files(self.root, TODAY))
        generated = len(self.commands)
        self.assertFalse(showcase_seed.files(self.root, TODAY))
        self.assertEqual(len(self.commands), generated)

    def test_a_rerun_on_a_later_day_renews_only_the_guide(self):
        showcase_seed.files(self.root, TODAY)
        generated = len(self.commands)
        self.assertTrue(showcase_seed.files(self.root, TODAY + timedelta(days=3)))
        self.assertEqual(len(self.commands), generated)

    def test_the_guide_covers_every_channel_without_a_gap(self):
        showcase_seed.guide(self.root, TODAY)
        guide = ET.parse(self.root / "guide.xml").getroot()
        channels = {channel.get("id") for channel in guide.iter("channel")}
        self.assertEqual(len(channels), len(showcase_seed.CHANNELS))
        for channel in channels:
            programs = [program for program in guide.iter("programme") if program.get("channel") == channel]
            self.assertEqual(programs[0].get("start"), "20260301000000 +0000")
            self.assertGreaterEqual(programs[-1].get("stop"), "20260315000000 +0000")
            for previous, following in zip(programs, programs[1:]):
                self.assertEqual(previous.get("stop"), following.get("start"))

    def test_the_feature_names_its_cast_and_genres(self):
        showcase_seed.nfo(self.root / "movie.nfo", "movie", showcase_seed.FEATURE)
        movie = ET.parse(self.root / "movie.nfo").getroot()
        self.assertEqual([actor.findtext("name") for actor in movie.iter("actor")], [name for name, _ in showcase_seed.CAST])
        self.assertEqual([genre.text for genre in movie.iter("genre")], list(showcase_seed.FEATURE["genres"]))


class ShowcaseLibrariesTest(unittest.TestCase):
    def setUp(self):
        self.folders = []
        self.posts = []
        for patch in (
            mock.patch.object(setup, "api", side_effect=self.api),
            # A developer SYNCPLAY_BACKEND=native must not switch the paths to host ones.
            mock.patch.object(setup, "backend", return_value=backend.DockerBackend()),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def api(self, path, method="GET", data=None, token=None):
        if path == "/Library/VirtualFolders":
            return self.folders
        if path.startswith("/Library/VirtualFolders?"):
            name = parse_qs(urlsplit(path).query)["name"][0]
            self.posts.append((name, data["LibraryOptions"]))
            self.folders.append({"Name": name, "Locations": [data["LibraryOptions"]["PathInfos"][0]["Path"]]})
            return None
        raise AssertionError(path)

    def test_libraries_are_added_once_and_never_fetch_online(self):
        self.assertTrue(showcase_seed.ensure_libraries("token"))
        self.assertFalse(showcase_seed.ensure_libraries("token"))
        self.assertEqual([name for name, _ in self.posts], [spec["name"] for spec in showcase_seed.LIBRARIES])
        for _, options in self.posts:
            for kind in options["TypeOptions"]:
                self.assertEqual((kind["MetadataFetchers"], kind["ImageFetchers"]), ([], []))

    def test_a_library_of_that_name_elsewhere_is_refused(self):
        self.folders.append({"Name": "Showcase Movies", "Locations": ["/media/mine"]})
        with self.assertRaisesRegex(RuntimeError, "/media/mine"):
            showcase_seed.ensure_libraries("token")
        self.assertEqual(self.posts, [])

    def test_no_library_shares_a_name_or_a_folder_with_the_catalog(self):
        self.assertFalse({spec["name"] for spec in showcase_seed.LIBRARIES} & {spec["name"] for spec in seed.LIBRARIES})
        self.assertFalse(any(spec["mount"].startswith(showcase_seed.MOUNT) for spec in seed.LIBRARIES))

    def test_the_mount_is_in_compose_and_created_before_docker_starts(self):
        self.assertIn(f"- ./.state/showcase:{showcase_seed.MOUNT}:ro", (showcase_seed.ROOT / "compose.yml").read_text())
        self.assertIn('"showcase"', (showcase_seed.ROOT / "setup.py").read_text())


class ShowcaseStateTest(unittest.TestCase):
    def setUp(self):
        self.items = [
            {"Id": name, "Name": name, "Type": kind, "RunTimeTicks": 1000}
            for spec in showcase_seed.LIBRARIES for name, kind in spec["expected"]
        ]
        # Kinds a library holds without the seed waiting for any one of them by name.
        self.items += [{"Id": kind, "Name": kind, "Type": kind} for kind in ("Season", "MusicArtist")]
        self.people = [{"Id": "actor", "Name": showcase_seed.CAST[0][0]}]
        self.live_tv = {"GuideDays": None, "TunerHosts": [], "ListingProviders": []}
        self.posts = []
        for patch in (
            mock.patch.object(setup, "api", side_effect=self.api),
            mock.patch.object(setup, "backend", return_value=backend.DockerBackend()),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def api(self, path, method="GET", data=None, token=None):
        route = urlsplit(path).path
        if method == "POST":
            self.posts.append((route, data))
            return None
        if route == "/Library/VirtualFolders":
            return [{"Name": spec["name"], "ItemId": spec["name"]} for spec in showcase_seed.LIBRARIES]
        if route == "/System/Configuration/livetv":
            return self.live_tv
        if route == "/Persons":
            return {"Items": self.people}
        if route.startswith("/LiveTv/"):
            return {"Items": [{"Name": name} for name in showcase_seed.CHANNELS]}
        kinds = parse_qs(urlsplit(path).query)["IncludeItemTypes"][0].split(",")
        return {"Items": [item for item in self.items if item["Type"] in kinds]}

    def state(self, name):
        return dict(self.posts).get(f"/UserItems/{name}/UserData")

    def test_every_item_gets_its_whole_state_back(self):
        showcase_seed.watch_state("token", "user")
        self.assertEqual(self.state("Six Quiet Doors"), {"PlaybackPositionTicks": 0, "Played": False, "IsFavorite": False})
        self.assertEqual(self.state("Borrowed Weather"), {"PlaybackPositionTicks": 750, "Played": False, "IsFavorite": False})
        self.assertEqual(self.state("Paper Satellites"), {"PlaybackPositionTicks": 0, "Played": True, "IsFavorite": False})
        self.assertTrue(self.state(showcase_seed.SERIES["title"])["IsFavorite"])
        self.assertEqual(len(self.posts), len(self.items))

    def test_live_tv_is_registered_once_and_in_one_write(self):
        showcase_seed.ensure_live_tv("token")
        self.assertEqual([route for route, _ in self.posts], ["/System/Configuration/livetv"])
        self.live_tv = self.posts.pop()[1]
        self.assertEqual((len(self.live_tv["TunerHosts"]), len(self.live_tv["ListingProviders"])), (1, 1))
        self.assertEqual(self.live_tv["GuideDays"], showcase_seed.GUIDE_DAYS)
        showcase_seed.ensure_live_tv("token")
        self.assertEqual(self.posts, [])

    def test_the_seed_waits_for_the_actor_whose_biography_it_writes(self):
        self.assertEqual(showcase_seed.missing("token", "user"), [])
        self.people = []
        self.assertEqual(showcase_seed.missing("token", "user"), [(showcase_seed.CAST[0][0], "Person")])


if __name__ == "__main__":
    unittest.main()
