package expo.modules.mpvplayer.audio

import kotlin.math.cbrt

/** What the audio engine tells mpv, apart from mpv itself. The Swift twin is ios/Audio/AudioMpv.swift. */
internal object AudioMpv {
    /** mpv's volume for a linear gain, 0 to 1: mpv cubes what it is given. */
    fun volume(gain: Double): Double = cbrt(gain) * 100
}
