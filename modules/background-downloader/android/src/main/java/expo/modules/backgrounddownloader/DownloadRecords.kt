package expo.modules.backgrounddownloader

import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** `DownloadActivityMetadata` of the JS contract. The rest of it is for the iOS live activity. */
class DownloadMetadataRecord : Record {
  @Field val itemId: String? = null
  @Field val title: String? = null
  @Field val labels: Map<String, String>? = null
  @Field val estimatedTotalBytes: Double? = null

  internal fun toDetails() = DownloadDetails(
    itemId, title, labels.orEmpty(), estimatedTotalBytes?.toLong() ?: 0
  )
}

/** `DownloadRetryPolicy` of the JS contract. */
class RetryPolicyRecord : Record {
  @Field val limit: Int = 0
  @Field val delaysMs: List<Double> = emptyList()
  @Field val intervalMs: Double = 0.0
  @Field val networkLossGraceMs: Double = 0.0

  internal fun toPolicy() = RetryPolicy(
    limit, delaysMs.map(Double::toLong), intervalMs.toLong(), networkLossGraceMs.toLong()
  )
}

/** `ManagedDownloadOptions` of the JS contract. */
class ManagedOptionsRecord : Record {
  @Field val transcoded: Boolean = false
  @Field val keptBytes: Double = 0.0
  @Field val allowMetered: Boolean = true
  @Field val retry: RetryPolicyRecord? = null
}
