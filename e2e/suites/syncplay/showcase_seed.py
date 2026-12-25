#!/usr/bin/env python3
"""Seed the showcase libraries on the throwaway SyncPlay server.

seed.py adds many bare items. This adds a few complete ones, for work on screens that need
artwork, people, chapters, tracks, audiobooks, live TV or watch progress. Titles, artwork,
audio and video are generated here, so screenshots of them can be published. Jellyfin may
still look up the people and authors online and download their photos.
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys
import time
import urllib.parse
import uuid
import xml.etree.ElementTree as ET
import zlib

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parents[1]))

from suites.syncplay import catalog_seed, seed, setup  # noqa: E402

MOUNT = "/showcase"
TICKS_PER_SECOND = 10_000_000
POLL_SECONDS = 1
WAIT_SECONDS = 180

POSTER = (800, 1200)
BACKDROP = (1920, 1080)
COVER = (800, 800)

CAST = (
    ("Ada Example", "Mara"), ("Ben Sample", "The Pilot"), ("Cleo Fixture", "Dr. Venn"),
    ("Dov Placeholder", "Radio Voice"), ("Eve Testcase", "Captain"),
)
BIOGRAPHY = (
    "Ada Example is a generated person. She has appeared in every test that needed an actor, "
    "and reads long biographies out loud, so that a block of text has enough lines to wrap, "
    "fade and expand."
)

FEATURE = {
    "title": "The Long Gradient", "year": 2024, "rating": 8.1, "critics": 91, "mpaa": "PG-13",
    "genres": ("Drama", "Adventure", "Mystery"),
    "plot": (
        "A lighthouse keeper finds that every sunset leaves one color behind. As the palette "
        "fills, the harbor, the sky and the people in it begin to change, and the last missing "
        "shade turns out to be the one nobody has a name for. It takes a storm, a borrowed boat "
        "and a patient cartographer to find it, and longer still to agree on what to call it."
    ),
}
FEATURE_CHAPTERS = ("Harbor", "First Color", "The Cartographer", "Storm", "The Missing Shade", "Credits")
FEATURE_CHAPTER_SECONDS = 30
SHORTS = tuple(
    {"title": title, "year": year, "rating": rating, "mpaa": "PG", "genres": (genre,),
     "plot": f"A generated {genre.lower()} film that lasts ten seconds."}
    for title, year, rating, genre in (
        ("Borrowed Weather", 2019, 6.4, "Comedy"), ("Paper Satellites", 2021, 7.2, "Science Fiction"),
        ("Six Quiet Doors", 2016, 5.8, "Mystery"), ("The Understudy's Atlas", 2022, 7.7, "Drama"),
    )
)
SERIES = {
    "title": "Harbor Lights", "year": 2023, "rating": 7.9, "mpaa": "TV-14", "genres": ("Drama",),
    "plot": "The night shift of a small harbor keeps every lamp lit, and every secret dim.",
}
EPISODES = (
    (1, 1, "Slack Water"), (1, 2, "Two Bells"), (1, 3, "Fog Signal"),
    (2, 1, "Spring Tide"), (2, 2, "Dead Reckoning"), (2, 3, "Landfall"),
)
ALBUM = {"artist": "The Placeholders", "title": "Songs for a Test Pattern"}
TRACKS = ("Color Bars", "Slow Fade", "Contrast Ratio", "Night Mode")
TRACK_SECONDS = 240
# Jellyfin 10.11 reports no chapters for a single audiobook file. The app shows the parts of a
# split book as its chapters, so one book is split and has a cover, and the other has neither.
SPLIT_BOOK = {"author": "Ivo Lorem", "title": "The Paper Harbor"}
BOOK_PARTS = ("Opening", "Low Tide", "The Letter", "High Water", "Epilogue")
PLAIN_BOOK = {"author": "Hana Dummy", "title": "Tides Without Names"}
BOOK_SECONDS = 300
CHANNELS = ("Harbor One", "Fixture News", "Sample Sports", "Mock Movies", "Kids Placeholder", "Test Pattern HD")
PROGRAMS = ("Morning Tide", "Evening Report", "The Quiet Quarter", "Open Water", "Late Colors", "Studio Six", "Weather Desk")
PROGRAM_MINUTES = (30, 60, 90)
GUIDE_DAYS = 14

LIBRARIES = (
    {
        "name": "Showcase Movies", "collectionType": "movies", "folder": "movies", "types": ("Movie",),
        "expected": [(film["title"], "Movie") for film in (FEATURE, *SHORTS)],
    },
    {
        "name": "Showcase Shows", "collectionType": "tvshows", "folder": "shows", "types": ("Series", "Season", "Episode"),
        "expected": [(SERIES["title"], "Series"), *((title, "Episode") for _, _, title in EPISODES)],
    },
    {
        "name": "Showcase Music", "collectionType": "music", "folder": "music", "types": ("MusicArtist", "MusicAlbum", "Audio"),
        "expected": [(ALBUM["title"], "MusicAlbum"), *((title, "Audio") for title in TRACKS)],
    },
    {
        "name": "Showcase Audiobooks", "collectionType": "books", "folder": "books", "types": ("AudioBook", "Book"),
        "expected": [(PLAIN_BOOK["title"], "AudioBook"), *((title, "AudioBook") for title in BOOK_PARTS)],
    },
)

# How far each item is watched, by name. The rest stays unwatched.
PROGRESS = {FEATURE["title"]: 0.4, "Borrowed Weather": 0.75, "Two Bells": 0.5, "Opening": 0.3}
PLAYED = ("Paper Satellites", "Slack Water")
FAVORITES = (FEATURE["title"], SERIES["title"], ALBUM["title"])


def ffmpeg(target, *arguments):
    """Write target once. Returns whether it was missing."""
    if target.is_file() and target.stat().st_size:
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    with catalog_seed.staged_output(target) as staged:
        # Several run at once: each one that reads the terminal would leave it without echo.
        subprocess.run(["ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y", *map(str, arguments), str(staged)], check=True)
    return True


def art(target, name, size):
    """A gradient whose colors follow from the name, so every run draws the same picture."""
    value = zlib.crc32(name.encode())
    colors = [f"0x{0x505050 + ((value >> shift) & 0x9F9F9F):06x}" for shift in (0, 5, 9)]
    width, height = size
    return ffmpeg(
        target, "-f", "lavfi",
        "-i", f"gradients=s={width}x{height}:n=3:c0={colors[0]}:c1={colors[1]}:c2={colors[2]}:seed={value % 1000}:d=1:r=1",
        "-frames:v", "1", "-q:v", "3",
    )


def silence(target, seconds, tags):
    codec = "flac" if target.suffix == ".flac" else "aac"
    return ffmpeg(
        target, "-f", "lavfi", "-t", seconds, "-i", "anullsrc=channel_layout=mono:sample_rate=44100",
        *(option for name, value in tags.items() for option in ("-metadata", f"{name}={value}")),
        "-c:a", codec, *(("-f", "ipod") if target.suffix == ".m4b" else ()),
    )


def audio_tags(title, artist, album, **extra):
    return {"title": title, "artist": artist, "album_artist": artist, "album": album, **extra}


def nfo(target, tag, film):
    root = ET.Element(tag)
    for name, value in (
        ("title", film["title"]), ("year", film["year"]), ("plot", film["plot"]), ("mpaa", film["mpaa"]),
        ("rating", film["rating"]), ("criticrating", film.get("critics")), ("studio", "Fixture Pictures"),
        ("director", "Fay Mockup"), ("credits", "Gus Stub"),
    ):
        if value is not None:
            ET.SubElement(root, name).text = str(value)
    for genre in film["genres"]:
        ET.SubElement(root, "genre").text = genre
    for name, role in CAST:
        actor = ET.SubElement(root, "actor")
        for field, value in (("name", name), ("role", role), ("type", "Actor")):
            ET.SubElement(actor, field).text = value
    return catalog_seed.write_if_changed(target, ET.tostring(root, encoding="unicode") + "\n")


def timestamp(seconds):
    return f"00:{seconds // 60:02d}:{seconds % 60:02d},000"


def feature_film(folder, work):
    """Three minutes with six chapters, two audio tracks and two subtitle tracks."""
    seconds = len(FEATURE_CHAPTERS) * FEATURE_CHAPTER_SECONDS
    subtitles = {
        language: "\n".join(
            f"{index + 1}\n{timestamp(start)} --> {timestamp(start + 5)}\n{word} {index + 1} of the test subtitles.\n"
            for index, start in enumerate(range(0, seconds, 6))
        )
        for language, word in (("eng", "Line"), ("spa", "Frase"))
    }
    for language, content in subtitles.items():
        catalog_seed.write_if_changed(work / f"{language}.srt", content)
    catalog_seed.write_if_changed(work / "chapters.txt", ";FFMETADATA1\n" + "".join(
        f"[CHAPTER]\nTIMEBASE=1/1\nSTART={index * FEATURE_CHAPTER_SECONDS}\nEND={(index + 1) * FEATURE_CHAPTER_SECONDS}\ntitle={title}\n"
        for index, title in enumerate(FEATURE_CHAPTERS)
    ))
    return ffmpeg(
        folder / f"{folder.name}.mkv",
        "-f", "lavfi", "-i", f"gradients=s=1280x720:r=24:d={seconds}:speed=0.008:n=4:seed=7:c0=0xf59e0b:c1=0x3b82f6:c2=0xec4899:c3=0x22c55e",
        "-f", "lavfi", "-t", seconds, "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
        "-i", work / "eng.srt", "-i", work / "spa.srt", "-i", work / "chapters.txt",
        "-map", "0:v", "-map", "1:a", "-map", "1:a", "-map", "2", "-map", "3",
        "-map_metadata", "4", "-map_chapters", "4",
        "-c:v", "libx264", "-preset", "ultrafast", "-crf", "28", "-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", "srt",
        *(option for kind in ("a", "s") for index, language in enumerate(("eng", "spa"))
          for option in (f"-metadata:s:{kind}:{index}", f"language={language}")),
        "-t", seconds,
    )


def guide(folder, today):
    """The channel list and a program guide that starts at midnight UTC of the given day."""
    root = ET.Element("tv")
    for number, name in enumerate(CHANNELS, 1):
        ET.SubElement(ET.SubElement(root, "channel", {"id": f"ch{number}"}), "display-name").text = name
    for number in range(1, len(CHANNELS) + 1):
        start, index = today, number
        while start < today + timedelta(days=GUIDE_DAYS):
            stop = start + timedelta(minutes=PROGRAM_MINUTES[index % len(PROGRAM_MINUTES)])
            program = ET.SubElement(root, "programme", {
                "start": f"{start:%Y%m%d%H%M%S} +0000", "stop": f"{stop:%Y%m%d%H%M%S} +0000", "channel": f"ch{number}",
            })
            ET.SubElement(program, "title").text = PROGRAMS[index % len(PROGRAMS)]
            ET.SubElement(program, "desc").text = "A generated program."
            start, index = stop, index + 1
    # Nothing serves these streams: the channels are there to be listed, not played.
    changed = catalog_seed.write_if_changed(folder / "channels.m3u", "#EXTM3U\n" + "".join(
        f'#EXTINF:-1 tvg-id="ch{number}" tvg-chno="{number}" tvg-name="{name}",{name}\nhttp://127.0.0.1:9/{number}.ts\n'
        for number, name in enumerate(CHANNELS, 1)
    ))
    return catalog_seed.write_if_changed(folder / "guide.xml", ET.tostring(root, encoding="unicode") + "\n") or changed


def files(root, today):
    """Create what is missing. Returns whether anything changed."""
    template = root / "work" / "short.mp4"
    catalog_seed.video_template(template)
    jobs = []
    for film in (FEATURE, *SHORTS):
        folder = root / "movies" / f"{film['title']} ({film['year']})"
        jobs += [
            (nfo, folder / "movie.nfo", "movie", film),
            (art, folder / "poster.jpg", film["title"], POSTER),
            (art, folder / "fanart.jpg", film["title"], BACKDROP),
            (feature_film, folder, root / "work") if film is FEATURE
            else (catalog_seed.copy_video, template, folder / f"{folder.name}.mp4"),
        ]
    show = root / "shows" / SERIES["title"]
    jobs += [
        (nfo, show / "tvshow.nfo", "tvshow", SERIES),
        (art, show / "poster.jpg", SERIES["title"], POSTER),
        (art, show / "fanart.jpg", SERIES["title"], BACKDROP),
    ]
    for season, number, title in EPISODES:
        stem = show / f"Season {season:02d}" / f"{SERIES['title']} S{season:02d}E{number:02d}"
        jobs += [
            (catalog_seed.copy_video, template, stem.with_suffix(".mp4")),
            (art, stem.with_name(f"{stem.name}-thumb.jpg"), title, (960, 540)),
            (catalog_seed.nfo, stem.with_suffix(".nfo"), "episodedetails", {
                "title": title, "showtitle": SERIES["title"], "season": season, "episode": number,
                "plot": f"Episode {number} of a generated season.",
            }),
        ]
    album = root / "music" / ALBUM["artist"] / ALBUM["title"]
    jobs.append((art, album / "folder.jpg", ALBUM["title"], COVER))
    for number, title in enumerate(TRACKS, 1):
        tags = audio_tags(title, ALBUM["artist"], ALBUM["title"], track=number)
        jobs.append((silence, album / f"{number:02d} {title}.flac", TRACK_SECONDS, tags))
    book = root / "books" / SPLIT_BOOK["author"] / SPLIT_BOOK["title"]
    jobs.append((art, book / "folder.jpg", SPLIT_BOOK["title"], COVER))
    for number, title in enumerate(BOOK_PARTS, 1):
        tags = audio_tags(title, SPLIT_BOOK["author"], SPLIT_BOOK["title"], track=number)
        jobs.append((silence, book / f"{number:02d} {title}.m4b", BOOK_SECONDS, tags))
    plain = PLAIN_BOOK["title"]
    tags = audio_tags(plain, PLAIN_BOOK["author"], plain)
    jobs.append((silence, root / "books" / PLAIN_BOOK["author"] / plain / f"{plain}.m4b", BOOK_SECONDS, tags))
    jobs.append((guide, root / "livetv", today))
    with ThreadPoolExecutor(4) as pool:
        return any([task.result() for task in [pool.submit(*job) for job in jobs]])


def ensure_libraries(token):
    host_path = setup.backend().host_path
    folders = {folder["Name"]: folder for folder in setup.api("/Library/VirtualFolders", token=token)}
    added = False
    for spec in LIBRARIES:
        path = host_path(f"{MOUNT}/{spec['folder']}")
        existing = folders.get(spec["name"])
        if existing:
            if existing.get("Locations") != [path]:
                raise RuntimeError(f"{spec['name']!r} exists with locations {existing.get('Locations')}; expected only {path}")
            continue
        query = urllib.parse.urlencode({"name": spec["name"], "collectionType": spec["collectionType"], "refreshLibrary": "false"})
        setup.api("/Library/VirtualFolders?" + query, "POST", {"LibraryOptions": seed.library_options(path, spec["types"])}, token)
        added = True
    return added


def ensure_live_tv(token):
    """Register the channels and the guide in one write.

    The endpoint of each one starts a guide refresh and cancels the running one. A refresh that
    is cancelled while it copies the guide leaves an empty copy, which Jellyfin reads for an hour.
    """
    host_path = setup.backend().host_path
    config = setup.api("/System/Configuration/livetv", token=token)
    channels, listings = host_path(f"{MOUNT}/livetv/channels.m3u"), host_path(f"{MOUNT}/livetv/guide.xml")
    tuners, providers = config.get("TunerHosts") or [], config.get("ListingProviders") or []
    if not any(tuner.get("Url") == channels for tuner in tuners):
        tuners = [*tuners, {"Id": uuid.uuid4().hex, "Type": "m3u", "Url": channels, "FriendlyName": "Showcase"}]
    if not any(provider.get("Path") == listings for provider in providers):
        providers = [*providers, {"Id": uuid.uuid4().hex, "Type": "xmltv", "Path": listings, "EnableAllTuners": True}]
    # Jellyfin loads seven days of a guide unless told otherwise.
    wanted = {**config, "GuideDays": GUIDE_DAYS, "TunerHosts": tuners, "ListingProviders": providers}
    if wanted != config:
        setup.api("/System/Configuration/livetv", "POST", wanted, token)


def refresh_guide(token):
    task = next(task for task in setup.api("/ScheduledTasks", token=token) if task["Key"] == "RefreshGuide")
    setup.api(f"/ScheduledTasks/Running/{task['Id']}", "POST", token=token)


def showcase_items(token, user):
    folders = {folder["Name"]: folder["ItemId"] for folder in setup.api("/Library/VirtualFolders", token=token)}
    found = {}
    for spec in LIBRARIES:
        query = urllib.parse.urlencode({
            "ParentId": folders[spec["name"]], "Recursive": "true",
            "IncludeItemTypes": ",".join(spec["types"]),
        })
        for item in setup.api(f"/Users/{user}/Items?{query}", token=token)["Items"]:
            found[(item["Name"], item["Type"])] = item
    return found


def lead_actor(token, user):
    """The person biography() writes to, or None until Jellyfin has created it."""
    name = CAST[0][0]
    people = setup.api("/Persons?" + urllib.parse.urlencode({"userId": user, "searchTerm": name}), token=token)["Items"]
    return next((person for person in people if person["Name"] == name), None)


def missing(token, user):
    found = showcase_items(token, user)
    pending = [name for spec in LIBRARIES for name in spec["expected"] if name not in found]
    channels = {channel["Name"] for channel in setup.api(f"/LiveTv/Channels?userId={user}", token=token)["Items"]}
    pending += [(name, "TvChannel") for name in CHANNELS if name not in channels]
    if not setup.api(f"/LiveTv/Programs?userId={user}&isAiring=true&limit=1", token=token)["Items"]:
        pending.append(("a program on air", "Program"))
    # Jellyfin saves a movie before it creates the people in it.
    if not lead_actor(token, user):
        pending.append((CAST[0][0], "Person"))
    return pending


def watch_state(token, user):
    """Set every field again on every run, because playing an item changes it."""
    for (name, _), item in showcase_items(token, user).items():
        setup.api(f"/UserItems/{item['Id']}/UserData?userId={user}", "POST", {
            "PlaybackPositionTicks": int(item["RunTimeTicks"] * PROGRESS[name]) if name in PROGRESS else 0,
            "Played": name in PLAYED, "IsFavorite": name in FAVORITES,
        }, token)


def biography(token, user):
    person = lead_actor(token, user)
    details = setup.api(f"/Items/{person['Id']}?userId={user}", token=token)
    if details.get("Overview") != BIOGRAPHY:
        setup.api(f"/Items/{person['Id']}", "POST", {**details, "Overview": BIOGRAPHY}, token)


def main():
    host = seed.credentials()["host"]
    token, user = host["token"], host["userId"]
    today = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    changed = files(setup.STATE / "showcase", today)
    changed = ensure_libraries(token) or changed
    ensure_live_tv(token)
    if changed or missing(token, user):
        setup.api("/Library/Refresh", "POST", token=token)
        refresh_guide(token)
    deadline = time.monotonic() + WAIT_SECONDS
    while pending := missing(token, user):
        if time.monotonic() > deadline:
            raise RuntimeError(f"Showcase not ready; missing: {pending}")
        time.sleep(POLL_SECONDS)
    watch_state(token, user)
    biography(token, user)
    print(json.dumps({"url": setup.URL, "libraries": [*(spec["name"] for spec in LIBRARIES), "Live TV"]}))


if __name__ == "__main__":
    main()
