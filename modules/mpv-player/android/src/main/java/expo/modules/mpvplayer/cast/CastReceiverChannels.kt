package expo.modules.mpvplayer.cast

import android.content.Context
import android.content.SharedPreferences
import expo.modules.mpvplayer.R

/** The receiver a build launches: the stable one, or the beta one that gets every change first. */
enum class CastReceiverChannel(val key: String) {
    STABLE("stable"),
    BETA("beta"),
}

/**
 * Which receiver the Cast SDK launches, read when it asks for its options, before any JS runs. The app's config
 * plugin (plugins/withCast.ts) writes both receiver ids and the build's default channel as string resources; the
 * module's own are empty, so a build that names no receiver has no Cast rather than someone else's receiver.
 */
object CastReceiverChannels {
    /** The user's choice, kept natively so the next launch reads it before any JS runs. */
    const val PREFS = "streamyfin_cast"
    const val STORED_CHANNEL = "receiver_channel"

    /** The stored choice while it names a channel, else the build's default, else stable. */
    fun channel(stored: String?, default: String?): CastReceiverChannel =
        parse(stored) ?: parse(default) ?: CastReceiverChannel.STABLE

    /** No fallback to the other channel's receiver: an empty id means no Cast. */
    fun appId(channel: CastReceiverChannel, stableAppId: String, betaAppId: String): String =
        when (channel) {
            CastReceiverChannel.STABLE -> stableAppId
            CastReceiverChannel.BETA -> betaAppId
        }

    fun current(context: Context): CastReceiverChannel =
        channel(storedChannel(prefs(context)), context.getString(R.string.streamyfin_cast_default_channel))

    /** "" when the build names no receiver for the channel in force: the SDK then neither discovers nor launches. */
    fun currentAppId(context: Context): String =
        appId(
            current(context),
            context.getString(R.string.streamyfin_cast_stable_app_id),
            context.getString(R.string.streamyfin_cast_beta_app_id),
        )

    /** Stores the choice, or removes it for null or an unknown name; calls `apply` only when the id in force changed. */
    fun store(context: Context, name: String?, apply: (appId: String) -> Unit): CastReceiverChannel =
        store(
            prefs(context),
            name,
            context.getString(R.string.streamyfin_cast_default_channel),
            context.getString(R.string.streamyfin_cast_stable_app_id),
            context.getString(R.string.streamyfin_cast_beta_app_id),
            apply,
        )

    // The id in force is the one the stored copy names: every change since launch went through here and was applied.
    // An unchanged id leaves the SDK alone, which would otherwise end the cast in progress.
    internal fun store(
        prefs: SharedPreferences,
        name: String?,
        default: String?,
        stableAppId: String,
        betaAppId: String,
        apply: (String) -> Unit,
    ): CastReceiverChannel {
        val before = appId(channel(storedChannel(prefs), default), stableAppId, betaAppId)
        val chosen = parse(name)
        prefs.edit().apply { if (chosen != null) putString(STORED_CHANNEL, chosen.key) else remove(STORED_CHANNEL) }.apply()
        val channel = chosen ?: channel(null, default)
        val after = appId(channel, stableAppId, betaAppId)
        if (after != before) apply(after)
        return channel
    }

    private fun parse(name: String?): CastReceiverChannel? = CastReceiverChannel.entries.firstOrNull { it.key == name }

    private fun prefs(context: Context): SharedPreferences = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    // getString() throws on a value of another type: a damaged copy reads as no choice.
    private fun storedChannel(prefs: SharedPreferences): String? =
        try {
            prefs.getString(STORED_CHANNEL, null)
        } catch (e: ClassCastException) {
            null
        }
}
