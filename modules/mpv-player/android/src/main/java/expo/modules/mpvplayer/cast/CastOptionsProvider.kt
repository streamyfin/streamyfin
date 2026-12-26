package expo.modules.mpvplayer.cast

import android.content.Context
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.CastMediaOptions
import com.google.android.gms.cast.framework.media.ImageHints
import com.google.android.gms.cast.framework.media.ImagePicker
import com.google.android.gms.cast.framework.media.MediaIntentReceiver
import com.google.android.gms.cast.framework.media.NotificationOptions
import com.google.android.gms.common.images.WebImage

/**
 * Read by the Cast SDK through the manifest meta-data at first use. The receiver is the one of
 * the channel in force at launch (CastReceiverChannels). The notification keeps the SDK's
 * controls and opens the app's remote player; the SDK's expanded controls are gone. The
 * receiver is stopped with the session, so a stop from the phone also clears the TV.
 */
class CastOptionsProvider : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions =
        CastOptions.Builder()
            .setReceiverApplicationId(CastReceiverChannels.currentAppId(context))
            .setCastMediaOptions(mediaOptions())
            .setStopReceiverApplicationWhenEndingSession(true)
            .build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null

    companion object {
        /** No expanded controller: a tap on the notification goes through [RemotePlayerLaunchActivity]. */
        internal fun mediaOptions(): CastMediaOptions {
            val notificationOptions = NotificationOptions.Builder()
                .setActions(
                    listOf(
                        MediaIntentReceiver.ACTION_REWIND,
                        MediaIntentReceiver.ACTION_TOGGLE_PLAYBACK,
                        MediaIntentReceiver.ACTION_FORWARD,
                        MediaIntentReceiver.ACTION_STOP_CASTING,
                    ),
                    intArrayOf(1, 3),
                )
                .setTargetActivityClassName(RemotePlayerLaunchActivity::class.java.name)
                .build()
            return CastMediaOptions.Builder()
                .setImagePicker(FirstImagePicker())
                .setNotificationOptions(notificationOptions)
                .build()
        }
    }

    /**
     * The receiver sends one artwork per item; the SDK asks for one per surface, through the hints call (the
     * type-only one is deprecated).
     */
    internal class FirstImagePicker : ImagePicker() {
        override fun onPickImage(metadata: MediaMetadata?, hints: ImageHints): WebImage? =
            metadata?.images?.firstOrNull()
    }
}
