import type { Api } from "@jellyfin/sdk";
import type { BaseItemPerson } from "@jellyfin/sdk/lib/generated-client/models";
import {
  getItemImageUrl,
  getItemImageUrlById,
} from "@/utils/jellyfin/image/getItemImageUrl";

/**
 * Who is on screen and when, from the X-Ray server plugin
 * (https://github.com/jobinlawrance/jellyfin-xray). Its API guide:
 * https://jobinlawrance.github.io/jellyfin-xray/
 */
export type XRayPerson = {
  /** The person's Jellyfin item id, without dashes. Optional. */
  Id?: string;
  Name: string;
  /** The character. Optional. */
  Role?: string;
};

export type XRayScene = {
  /** Seconds from the start of the file. */
  Start: number;
  /** Seconds; not part of the scene itself. */
  End: number;
  /** Indexes into the timeline's People, leading roles first. */
  People: number[];
};

export type XRayTimeline = {
  Preview: boolean;
  People: XRayPerson[];
  Scenes: XRayScene[];
};

/** A person of the scene, ready to draw. */
export type InScenePerson = {
  name: string;
  role?: string;
  imageUrl?: string;
};

/** What the players receive: the cast once, and each scene as indexes into it. */
export type InSceneTimeline = {
  people: InScenePerson[];
  scenes: { startSec: number; endSec: number; people: number[] }[];
};

/** The headshot's box in the In Scene panel, in layout points. */
export const IN_SCENE_IMAGE_SIZE = 40;

const xrayPath = (mediaSourceId: string) =>
  `/XRay/Items/${encodeURIComponent(mediaSourceId)}`;

/**
 * The timeline of a media source, or null when the server has none: the plugin
 * is not installed, the video has not been analysed yet, or the request failed.
 */
export const fetchXRayTimeline = async (
  api: Api,
  mediaSourceId: string,
): Promise<XRayTimeline | null> => {
  try {
    const { data } = await api.pluginGet<XRayTimeline>(xrayPath(mediaSourceId));
    if (!Array.isArray(data?.People) || !Array.isArray(data?.Scenes)) {
      return null;
    }
    return data;
  } catch {
    // A 404 is the normal answer without the plugin; X-Ray is never worth
    // failing playback for.
    return null;
  }
};

const sameId = (a: string | null | undefined, b: string | null | undefined) =>
  !!a &&
  !!b &&
  a.replace(/-/g, "").toLowerCase() === b.replace(/-/g, "").toLowerCase();

/**
 * The timeline the players draw: headshots come from the item's cast, which
 * carries their tags, and only a person missing from it falls back to an
 * untagged request by id.
 */
export const toInSceneTimeline = (
  timeline: XRayTimeline,
  api: Api | null | undefined,
  cast: BaseItemPerson[] | null | undefined,
): InSceneTimeline => ({
  people: timeline.People.map((person) => {
    const size = { width: IN_SCENE_IMAGE_SIZE, height: IN_SCENE_IMAGE_SIZE };
    const member = cast?.find((m) => sameId(m.Id, person.Id));
    const imageUrl = member
      ? getItemImageUrl(api, member, "primary", size)
      : getItemImageUrlById(api, person.Id, "Primary", size);
    return {
      name: person.Name,
      role: person.Role || undefined,
      imageUrl: imageUrl ?? undefined,
    };
  }),
  scenes: timeline.Scenes.map((scene) => ({
    startSec: scene.Start,
    endSec: scene.End,
    people: scene.People,
  })),
});

/** The people of the scene at a position, leading roles first. */
export const peopleInScene = (
  timeline: InSceneTimeline | null | undefined,
  positionSec: number,
): InScenePerson[] => {
  const scene = timeline?.scenes.find(
    (s) => positionSec >= s.startSec && positionSec < s.endSec,
  );
  if (!scene || !timeline) return [];
  return scene.people.flatMap((index) => timeline.people[index] ?? []);
};
