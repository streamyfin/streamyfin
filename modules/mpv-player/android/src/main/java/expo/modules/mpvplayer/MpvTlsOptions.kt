package expo.modules.mpvplayer

/**
 * Has mpv check https certificates against [caFile], the CAs the app trusts
 * (see [MpvTrustAnchors]). Set on every mpv handle before initialize().
 *
 * Without the file the check stays on and https streams fail, as the app's
 * own requests do with a server it does not trust: there is no setting to
 * turn it off.
 */
internal fun applyMpvTlsOptions(
    caFile: String?,
    setOption: (name: String, value: String) -> Int,
    warn: (String) -> Unit,
) {
    val options = listOfNotNull("tls-verify" to "yes", caFile?.let { "tls-ca-file" to it })
    for ((name, value) in options) {
        val result = setOption(name, value)
        if (result < 0) warn("mpv refused $name=$value (error $result), https streams may not open")
    }
}
