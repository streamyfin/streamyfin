package expo.modules.mpvplayer

internal fun replaceMpvHttpHeaders(headers: Map<String, String>?, command: (Array<String>) -> Unit) {
    command(arrayOf("no-osd", "change-list", "http-header-fields", "clr", ""))
    headers?.forEach { (name, value) ->
        command(arrayOf("no-osd", "change-list", "http-header-fields", "append", "$name: $value"))
    }
}
