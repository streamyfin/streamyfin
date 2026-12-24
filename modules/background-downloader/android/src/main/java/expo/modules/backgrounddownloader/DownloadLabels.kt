package expo.modules.backgrounddownloader

/**
 * The texts of the notification in the app's language, which JS sends with each download. The last
 * ones stay for as long as the process: a service that Android starts again without the app has
 * none, and shows the app's name rather than wait for the disk before startForeground().
 */
internal object DownloadLabels {
  @Volatile
  private var labels: Map<String, String> = emptyMap()

  /** @param metadata as JS sent it. Without labels in it, the last ones stay. */
  fun remember(metadata: Map<String, Any?>?) {
    val sent = metadata?.get("labels") as? Map<*, *> ?: return
    labels = sent.entries.mapNotNull { (state, text) ->
      if (state is String && text is String && text.isNotEmpty()) state to text else null
    }.toMap()
  }

  /** @param state one of the states of `labels` in BackgroundDownloader.types.ts. */
  fun of(state: String): String? = labels[state]
}
