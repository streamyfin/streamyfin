import type {
  MediaSourceInfo,
  MediaStream,
} from "@jellyfin/sdk/lib/generated-client";
import { closestLanguageMatches } from "@/utils/jellyfin/subtitleUtils";

abstract class StreamRankerStrategy {
  abstract streamType: string;

  abstract rankStream(
    prevIndex: number,
    prevSource: MediaSourceInfo,
    mediaStreams: MediaStream[],
    trackOptions: any,
  ): void;

  /**
   * Score how well a candidate stream matches the previously selected stream.
   * Overridable so subtitle ranking can add mode (forced / hearing-impaired)
   * awareness without changing audio behavior.
   */
  protected computeScore(
    prevStream: MediaStream,
    stream: MediaStream,
    prevRelIndex: number,
    newRelIndex: number,
    isSameLanguage: boolean,
  ): number {
    let score = 0;

    if (prevStream.Codec === stream.Codec) {
      score += 1;
    }
    if (prevRelIndex === newRelIndex) {
      score += 1;
    }
    if (
      prevStream.DisplayTitle &&
      prevStream.DisplayTitle === stream.DisplayTitle
    ) {
      score += 2;
    }
    // The language alone clears the threshold: another version or release of
    // the same film often encodes the track differently (AAC against TrueHD),
    // titles it differently and lists it elsewhere, and the pick must survive.
    if (isSameLanguage) {
      score += 3;
    }

    return score;
  }

  /** The tracks in the picked language that a pick may land on. */
  protected narrow(
    _prevStream: MediaStream,
    sameLanguage: MediaStream[],
  ): MediaStream[] {
    return sameLanguage;
  }

  protected rank(
    prevIndex: number,
    prevSource: MediaSourceInfo,
    mediaStreams: MediaStream[],
    trackOptions: any,
  ): void {
    if (prevIndex === -1) {
      console.debug("AutoSet Subtitle - No Stream Set");
      trackOptions[`Default${this.streamType}StreamIndex`] = -1;
      // A deliberate "off" selection is a valid match to retain — flag it so
      // callers don't fall back to language preferences / subtitle mode.
      trackOptions.matched = true;
      return;
    }

    if (!prevSource.MediaStreams || !mediaStreams) {
      console.debug(`AutoSet ${this.streamType} - No MediaStreams`);
      return;
    }

    let bestStreamIndex = null;
    let bestStreamScore = 0;

    // By Index, not position: a library that drops embedded subtitles leaves
    // their Index unused, so the list has gaps.
    const prevStream = prevSource.MediaStreams.find(
      (stream) => stream.Index === prevIndex,
    );

    if (!prevStream) {
      console.debug(`AutoSet ${this.streamType} - No prevStream`);
      return;
    }

    console.debug(
      `AutoSet ${this.streamType} - Previous was ${prevStream.Index} - ${prevStream.DisplayTitle}`,
    );

    let prevRelIndex = 0;
    for (const stream of prevSource.MediaStreams) {
      if (stream.Type !== this.streamType) {
        continue;
      }

      if (stream.Index === prevIndex) {
        break;
      }

      prevRelIndex += 1;
    }

    // Two files can tag one language differently ("swe" and "sv"). Only the
    // closest tags count, so "pt-BR" is not taken for a bare "por" beside it.
    const sameLanguage =
      prevStream.Language === "und"
        ? []
        : closestLanguageMatches(
            mediaStreams.filter((stream) => stream.Type === this.streamType),
            prevStream.Language,
            (stream) => stream.Language,
          );

    // The language comes before a likeness in codec, title or place. Without
    // it in this file, every track is weighed.
    const candidates = sameLanguage.length
      ? this.narrow(prevStream, sameLanguage)
      : null;

    let newRelIndex = 0;
    for (const stream of mediaStreams) {
      if (stream.Type !== this.streamType) {
        continue;
      }

      const score = this.computeScore(
        prevStream,
        stream,
        prevRelIndex,
        newRelIndex,
        sameLanguage.includes(stream),
      );

      console.debug(
        `AutoSet ${this.streamType} - Score ${score} for ${stream.Index} - ${stream.DisplayTitle}`,
      );
      const isCandidate = !candidates || candidates.includes(stream);
      if (isCandidate && score > bestStreamScore && score >= 3) {
        bestStreamScore = score;
        bestStreamIndex = stream.Index;
      }

      newRelIndex += 1;
    }

    if (bestStreamIndex != null) {
      console.debug(
        `AutoSet ${this.streamType} - Using ${bestStreamIndex} score ${bestStreamScore}.`,
      );
      trackOptions[`Default${this.streamType}StreamIndex`] = bestStreamIndex;
      trackOptions.matched = true;
    } else {
      console.debug(
        `AutoSet ${this.streamType} - Threshold not met. Using default.`,
      );
    }
  }
}

class SubtitleStreamRanker extends StreamRankerStrategy {
  streamType = "Subtitle";

  /**
   * Forced subtitles hold a few lines and regular ones all of them, so a pick
   * stays on its kind whenever the file has it in that language.
   */
  protected narrow(
    prevStream: MediaStream,
    sameLanguage: MediaStream[],
  ): MediaStream[] {
    const sameKind = sameLanguage.filter(
      (stream) => !!stream.IsForced === !!prevStream.IsForced,
    );
    return sameKind.length ? sameKind : sameLanguage;
  }

  /**
   * Subtitle scoring that retains both language and mode across episodes.
   *
   * - When the previous track has a language: a language match is weighted high
   *   (+3) so it clears the threshold even when codec / title / position differ,
   *   and mode (forced / hearing-impaired) comes first among same-language
   *   tracks. Different-language candidates get no language or mode
   *   points, so they can never be selected on mode alone (no cross-language
   *   hijack).
   * - When the previous track has NO usable language (common for SRT/SUBRIP):
   *   language can't help, so mode (forced / hearing-impaired) + codec + relative
   *   position become the identity signal. Without this, unlabeled subtitles
   *   score only codec+relIndex (≤2) and the selection is silently lost.
   */
  protected computeScore(
    prevStream: MediaStream,
    stream: MediaStream,
    prevRelIndex: number,
    newRelIndex: number,
    isSameLanguage: boolean,
  ): number {
    let score = 0;

    if (prevStream.Codec === stream.Codec) {
      score += 1;
    }
    if (prevRelIndex === newRelIndex) {
      score += 1;
    }
    if (
      prevStream.DisplayTitle &&
      prevStream.DisplayTitle === stream.DisplayTitle
    ) {
      score += 2;
    }

    const prevHasLanguage =
      !!prevStream.Language && prevStream.Language !== "und";

    if (isSameLanguage) {
      score += 3;
    } else if (prevHasLanguage) {
      // Previous track had a language but this candidate's differs — do not award
      // mode points, so a different language is never matched on mode alone.
      return score;
    }

    // Either the language matched, or the previous track had no language (so mode
    // is the primary identity). Normalize the flags to booleans since
    // IsForced / IsHearingImpaired may be undefined.
    const sameForced = !!prevStream.IsForced === !!stream.IsForced;
    const sameHearingImpaired =
      !!prevStream.IsHearingImpaired === !!stream.IsHearingImpaired;
    if (sameForced) {
      score += 2;
    }
    if (sameHearingImpaired) {
      score += 1;
    }
    // The same mode outweighs codec, position and title together (4). narrow()
    // only sorts forced tracks, and only in a known language: this covers the
    // hearing impaired ones, and the tracks that have no language.
    const sameLanguage =
      isSameLanguage || !stream.Language || stream.Language === "und";
    if (sameForced && sameHearingImpaired && sameLanguage) {
      score += 4;
    }

    return score;
  }

  rankStream(
    prevIndex: number,
    prevSource: MediaSourceInfo,
    mediaStreams: MediaStream[],
    trackOptions: any,
  ): void {
    super.rank(prevIndex, prevSource, mediaStreams, trackOptions);
  }
}

class AudioStreamRanker extends StreamRankerStrategy {
  streamType = "Audio";

  rankStream(
    prevIndex: number,
    prevSource: MediaSourceInfo,
    mediaStreams: MediaStream[],
    trackOptions: any,
  ): void {
    super.rank(prevIndex, prevSource, mediaStreams, trackOptions);
  }
}

class StreamRanker {
  private strategy: StreamRankerStrategy;

  constructor(strategy: StreamRankerStrategy) {
    this.strategy = strategy;
  }

  setStrategy(strategy: StreamRankerStrategy) {
    this.strategy = strategy;
  }

  rankStream(
    prevIndex: number,
    prevSource: MediaSourceInfo,
    mediaStreams: MediaStream[],
    trackOptions: any,
  ) {
    this.strategy.rankStream(prevIndex, prevSource, mediaStreams, trackOptions);
  }
}

export { AudioStreamRanker, StreamRanker, SubtitleStreamRanker };
