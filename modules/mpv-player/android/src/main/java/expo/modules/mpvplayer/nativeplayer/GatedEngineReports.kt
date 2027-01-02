package expo.modules.mpvplayer.nativeplayer

import expo.modules.mpvplayer.nativeplayer.engine.TransportEngine

/**
 * The engine's reports, held back while the engine still plays the stream being replaced.
 *
 * An in-place swap applies the replacement's config before the load runs, and the load waits for the display mode to
 * settle. Until it runs, the engine is still playing the outgoing stream, so everything it reports — the position, the
 * duration, the end of the file — describes that stream and not the replacement. Forwarded, its end dismisses the
 * player over the replacement still waiting, and its remaining time arms a next-episode countdown on it that nothing
 * clears when the replacement loads.
 *
 * Only the reports that describe the stream are held back. The rest describe the player (loading, pause, tracks,
 * errors) and are the replacement's to hear as much as the outgoing stream's.
 */
internal class GatedEngineReports(
    private val reports: TransportEngine.Delegate,
    private val isCurrent: () -> Boolean,
) : TransportEngine.Delegate by reports {

    override fun onPositionChanged(position: Double, duration: Double, cacheSeconds: Double) {
        if (isCurrent()) reports.onPositionChanged(position, duration, cacheSeconds)
    }

    // Its default forwards to onPositionChanged, which the delegation above would take straight to the reports.
    override fun onSeekCompleted(requestId: Long, position: Double, duration: Double, cacheSeconds: Double) {
        if (isCurrent()) reports.onSeekCompleted(requestId, position, duration, cacheSeconds)
    }

    override fun onPlaybackEnded() {
        if (isCurrent()) reports.onPlaybackEnded()
    }
}
