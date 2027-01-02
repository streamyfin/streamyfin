package expo.modules.mpvplayer.nativeplayer.ui

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.PlaylistAdd
import androidx.compose.material.icons.automirrored.filled.PlaylistPlay
import androidx.compose.material.icons.filled.Album
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Delete
import androidx.compose.material.icons.filled.Download
import androidx.compose.material.icons.filled.DownloadDone
import androidx.compose.material.icons.filled.Info
import androidx.compose.material.icons.filled.LibraryAdd
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Person
import androidx.compose.material.icons.filled.PersonSearch
import androidx.compose.material.icons.filled.RotateRight
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MenuDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import expo.modules.mpvplayer.nativeplayer.PlayerConstants
import expo.modules.mpvplayer.nativeplayer.PlayerViewModel
import expo.modules.mpvplayer.nativeplayer.audio.AudioButtonMenu
import expo.modules.mpvplayer.nativeplayer.audio.AudioMenuLine

// The chrome's menus, apart from the bar that shows them: the local top bar and the remote screen's rows open
// the same ones. Each takes the content of its button, called with what opens the menu; the menu reads the
// capabilities as it did in the bar. Twin: PlayerMenus.swift.

/** Keeps the controls up while a menu is [open]: it is drawn with them and would leave with them. */
@Composable
private fun HoldControlsWhile(open: Boolean, viewModel: PlayerViewModel) {
    DisposableEffect(open, viewModel) {
        if (open) viewModel.menuOpened()
        // The menu's button can go while it is open, in a bar that folds it into another.
        onDispose { if (open) viewModel.menuClosed() }
    }
}

/** Playback speed presets. */
@Composable
fun SpeedMenu(
    viewModel: PlayerViewModel,
    button: @Composable (open: () -> Unit) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    HoldControlsWhile(open = expanded, viewModel)
    Box {
        button { expanded = true }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false }
        ) {
            SpeedMenuItems(viewModel) { expanded = false }
        }
    }
}

/** The speed presets, as the entries of a menu: the speed menu's, or a section of More in a compact bar. */
@Composable
private fun SpeedMenuItems(viewModel: PlayerViewModel, onPicked: () -> Unit) {
    PlayerConstants.SPEED_PRESETS.forEach { opt ->
        DropdownMenuItem(
            text = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(speedLabel(opt))
                    if (kotlin.math.abs(viewModel.speed - opt) < 0.01) {
                        Spacer(modifier = Modifier.width(8.dp))
                        ChosenCheck()
                    }
                }
            },
            onClick = {
                viewModel.setSpeed(opt)
                onPicked()
            }
        )
    }
}

/** Audio tracks, then mpv's audio sync, volume boost, dialogue boost and mono downmix. */
@Composable
fun AudioMenu(
    viewModel: PlayerViewModel,
    /** False while the remote screen's track menus are inactive: an open menu closes. */
    enabled: Boolean = true,
    button: @Composable (open: () -> Unit) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    HoldControlsWhile(open = expanded && enabled, viewModel)
    LaunchedEffect(enabled) { if (!enabled) expanded = false }
    Box {
        button { expanded = true }
        DropdownMenu(
            expanded = expanded && enabled,
            onDismissRequest = { expanded = false }
        ) {
            Text(
                text = viewModel.strings.get("audio", "Audio Tracks"),
                fontWeight = FontWeight.Bold,
                fontSize = 13.sp,
                color = Color.Gray,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
            )

            viewModel.audioMenu.forEach { item ->
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            TrackRowLabel(item.label, item.detail)
                            if (item.selected) {
                                Spacer(modifier = Modifier.width(8.dp))
                                ChosenCheck()
                            }
                        }
                    },
                    onClick = {
                        viewModel.selectAudio(item)
                        expanded = false
                    }
                )
            }

            // The blocks below drive mpv-only engine calls (no-ops on
            // the Media3 engine) — hidden for an exo session.
            if (viewModel.isMpvEngine && viewModel.capabilities.decoderSettings) {
                HorizontalDivider()

                // Sync Delays
                Text(
                    text = viewModel.strings.get("audioSync", "Audio Sync"),
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    color = Color.Gray,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                )
                PlayerConstants.SYNC_OFFSET_PRESETS.forEach { offset ->
                    DropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(syncOffsetLabel(offset))
                                if (kotlin.math.abs(viewModel.audioDelay - offset) < 0.01) {
                                    Spacer(modifier = Modifier.width(8.dp))
                                    ChosenCheck()
                                }
                            }
                        },
                        onClick = {
                            viewModel.setAudioDelay(offset)
                            expanded = false
                        }
                    )
                }

                HorizontalDivider()

                // Volume Boost
                Text(
                    text = viewModel.strings.get("volumeBoost", "Volume Boost"),
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    color = Color.Gray,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                )
                PlayerConstants.VOLUME_BOOST_PRESETS.forEach { percent ->
                    DropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(if (percent == 100) viewModel.strings.get("off", "Off") else "$percent%")
                                if (viewModel.volumeBoostPercent == percent) {
                                    Spacer(modifier = Modifier.width(8.dp))
                                    ChosenCheck()
                                }
                            }
                        },
                        onClick = {
                            viewModel.setVolumeBoost(percent)
                            expanded = false
                        }
                    )
                }

                HorizontalDivider()

                // Dialogue Boost
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(viewModel.strings.get("dialogueBoost", "Dialogue Boost"))
                            if (viewModel.dialogueBoostEnabled) {
                                Spacer(modifier = Modifier.width(8.dp))
                                ChosenCheck()
                            }
                        }
                    },
                    onClick = {
                        viewModel.toggleDialogueBoost()
                        expanded = false
                    }
                )

                // Mono Downmix
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(viewModel.strings.get("monoAudio", "Mono Audio"))
                            if (viewModel.monoAudioEnabled) {
                                Spacer(modifier = Modifier.width(8.dp))
                                ChosenCheck()
                            }
                        }
                    },
                    onClick = {
                        viewModel.toggleMonoAudio()
                        expanded = false
                    }
                )
            }
        }
    }
}

/** Subtitle tracks, then size, sync and the subtitle search. */
@Composable
fun SubtitleMenu(
    viewModel: PlayerViewModel,
    /** False while the remote screen's track menus are inactive: an open menu closes. */
    enabled: Boolean = true,
    button: @Composable (open: () -> Unit) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    HoldControlsWhile(open = expanded && enabled, viewModel)
    LaunchedEffect(enabled) { if (!enabled) expanded = false }
    Box {
        button { expanded = true }
        DropdownMenu(
            expanded = expanded && enabled,
            onDismissRequest = { expanded = false }
        ) {
            Text(
                text = viewModel.strings.get("subtitles", "Subtitles"),
                fontWeight = FontWeight.Bold,
                fontSize = 13.sp,
                color = Color.Gray,
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
            )

            viewModel.subtitleMenu.forEach { item ->
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            TrackRowLabel(item.label, item.detail)
                            if (item.selected) {
                                Spacer(modifier = Modifier.width(8.dp))
                                ChosenCheck()
                            }
                        }
                    },
                    onClick = {
                        viewModel.selectSubtitle(item)
                        expanded = false
                    }
                )
            }

            HorizontalDivider()

            if (!viewModel.subtitleScaleLocked && viewModel.capabilities.decoderSettings) {
                Text(
                    text = viewModel.strings.get("subtitleSize", "Subtitle Size"),
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    color = Color.Gray,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                )
                DropdownMenuItem(
                    text = { Text("${viewModel.subtitleScale}×") },
                    onClick = {
                        expanded = false
                        viewModel.showSubtitleScaleOverlay = true
                    }
                )
                HorizontalDivider()
            }

            if (viewModel.capabilities.decoderSettings) {
                // Subtitle Sync
                Text(
                    text = viewModel.strings.get("subtitleSync", "Subtitle Sync"),
                    fontWeight = FontWeight.Bold,
                    fontSize = 13.sp,
                    color = Color.Gray,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
                )
                PlayerConstants.SYNC_OFFSET_PRESETS.forEach { offset ->
                    DropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(syncOffsetLabel(offset))
                                if (kotlin.math.abs(viewModel.subtitleDelay - offset) < 0.01) {
                                    Spacer(modifier = Modifier.width(8.dp))
                                    ChosenCheck()
                                }
                            }
                        },
                        onClick = {
                            viewModel.setSubtitleDelay(offset)
                            expanded = false
                        }
                    )
                }
            }

            if (viewModel.uiOptions.subtitleSearchEnabled) {
                HorizontalDivider()
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.Search, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(viewModel.strings.get("searchSubtitles", "Search Subtitles"))
                        }
                    },
                    onClick = {
                        expanded = false
                        viewModel.openSubtitleSearch()
                    }
                )
            }
        }
    }
}

/** A menu made of the lines JS wrote for one of the audio screen's buttons; a choice comes back by its id. */
@Composable
internal fun AudioLinesMenu(menu: AudioButtonMenu, onPick: (String) -> Unit, button: @Composable (open: () -> Unit) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    Box {
        button { expanded = true }
        DropdownMenu(expanded = expanded, onDismissRequest = { expanded = false }) {
            menu.title?.let { MenuHeading(it) }
            AudioLineItems(menu.lines) {
                expanded = false
                onPick(it)
            }
        }
    }
}

/** JS's lines, as the entries of a menu. */
@Composable
private fun AudioLineItems(lines: List<AudioMenuLine>, onPick: (String) -> Unit) = lines.forEach { line ->
    if (line.separatorBefore) HorizontalDivider()
    DropdownMenuItem(
        text = {
            Row(verticalAlignment = Alignment.CenterVertically) {
                audioLineIcon(line.icon)?.let {
                    Icon(it, contentDescription = null, modifier = Modifier.size(16.dp))
                    Spacer(modifier = Modifier.width(8.dp))
                }
                Text(line.label)
                if (line.checked) {
                    Spacer(modifier = Modifier.width(8.dp))
                    ChosenCheck()
                }
            }
        },
        onClick = { onPick(line.id) },
        enabled = line.enabled,
        colors = if (line.destructive) MenuDefaults.itemColors(textColor = DestructiveColor) else MenuDefaults.itemColors(),
    )
}

/** What removes something: red, as iOS's destructive role. */
internal val DestructiveColor = Color(PlayerConstants.DESTRUCTIVE_COLOR)

/** The icon for JS's name of it (AudioPlayerMenuIcon); none for a name this version does not know. */
private fun audioLineIcon(icon: String?): ImageVector? = when (icon) {
    "playNext" -> Icons.AutoMirrored.Filled.PlaylistPlay
    "addToQueue" -> Icons.AutoMirrored.Filled.PlaylistAdd
    "addToPlaylist" -> Icons.Default.LibraryAdd
    "download" -> Icons.Default.Download
    "downloaded" -> Icons.Default.DownloadDone
    "delete" -> Icons.Default.Delete
    "album" -> Icons.Default.Album
    "artist" -> Icons.Default.Person
    else -> null
}

@Composable
private fun MenuHeading(text: String) = Text(
    text = text,
    fontWeight = FontWeight.Bold,
    fontSize = 13.sp,
    color = Color.Gray,
    modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
)

/**
 * Zoom and speed when the bar is compact, quality, chapters, sleep timer, rotate, lock and technical info; the audio
 * screen's own lines ([audio]) come first.
 */
@Composable
fun MoreMenu(
    viewModel: PlayerViewModel,
    compact: Boolean,
    audio: AudioButtonMenu? = null,
    onAudioLine: (String) -> Unit = {},
    button: @Composable (open: () -> Unit) -> Unit,
) {
    var expanded by remember { mutableStateOf(false) }
    HoldControlsWhile(open = expanded, viewModel)
    Box {
        button { expanded = true }
        DropdownMenu(
            expanded = expanded,
            onDismissRequest = { expanded = false }
        ) {
            AudioLineItems(audio?.lines.orEmpty()) {
                expanded = false
                onAudioLine(it)
            }

            if (compact && viewModel.capabilities.zoom) {
                DropdownMenuItem(
                    text = { Text(viewModel.strings.get("zoomToFill", "Zoom to Fill")) },
                    onClick = {
                        viewModel.toggleZoomToFill()
                        expanded = false
                    }
                )
                HorizontalDivider()
            }

            // Speed, under the same conditions as the button a wide bar has for it.
            if (compact && viewModel.canChangeSpeed && viewModel.capabilities.speed) {
                MenuHeading(viewModel.strings.get("speed", "Speed"))
                SpeedMenuItems(viewModel) { expanded = false }
                HorizontalDivider()
            }

            // Quality options
            QualityMenuItems(viewModel) { expanded = false }

            // Chapters
            ChapterMenuItems(viewModel) { expanded = false }

            // Sleep Timer
            val showsSleepTimer = !viewModel.syncPlayActive && viewModel.capabilities.sleepTimer
            if (showsSleepTimer) {
                MenuHeading(viewModel.strings.get("sleepTimer", "Sleep Timer"))
                if (viewModel.sleepTimerMinutes != null) {
                    DropdownMenuItem(
                        text = { Text(viewModel.strings.get("sleepTimerOff", "Turn Off")) },
                        onClick = {
                            viewModel.cancelSleepTimer()
                            expanded = false
                        }
                    )
                }
                PlayerConstants.SLEEP_TIMER_PRESET_MINUTES.forEach { mins ->
                    DropdownMenuItem(
                        text = {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(sleepTimerLabel(mins))
                                if (viewModel.sleepTimerMinutes == mins) {
                                    Spacer(modifier = Modifier.width(8.dp))
                                    ChosenCheck()
                                }
                            }
                        },
                        onClick = {
                            viewModel.setSleepTimer(mins)
                            expanded = false
                        }
                    )
                }
            }

            // Only under a line: the audio screen's menu may start here.
            if (audio?.lines?.isNotEmpty() == true || viewModel.qualityMenu.isNotEmpty() || viewModel.chapters.isNotEmpty() || showsSleepTimer) {
                HorizontalDivider()
            }

            // Rotate
            if (viewModel.capabilities.rotate) DropdownMenuItem(
                text = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.RotateRight, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(viewModel.strings.get("rotate", "Rotate"))
                    }
                },
                onClick = {
                    viewModel.requestRotate()
                    expanded = false
                }
            )

            // Lock Controls
            if (viewModel.capabilities.lockControls) DropdownMenuItem(
                text = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Default.Lock, contentDescription = null, modifier = Modifier.size(16.dp))
                        Spacer(modifier = Modifier.width(8.dp))
                        Text(viewModel.strings.get("lockControls", "Lock Controls"))
                    }
                },
                onClick = {
                    viewModel.lockControls()
                    expanded = false
                }
            )

            // Who's on screen
            viewModel.onScreenPeople?.takeIf { it.canName }?.let { people ->
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.PersonSearch, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(viewModel.strings.get("onScreenPeople"))
                            if (people.isEnabled) {
                                Spacer(modifier = Modifier.width(8.dp))
                                ChosenCheck()
                            }
                        }
                    },
                    onClick = {
                        viewModel.toggleOnScreenPeople()
                        expanded = false
                    }
                )
            }

            if (viewModel.capabilities.technicalInfo) {
                // Technical Info
                DropdownMenuItem(
                    text = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Default.Info, contentDescription = null, modifier = Modifier.size(16.dp))
                            Spacer(modifier = Modifier.width(8.dp))
                            Text(viewModel.strings.get("technicalInfo", "Technical Info"))
                            // Checked while the panel is up, as the menu's other rows.
                            if (viewModel.showTechnicalInfo) {
                                Spacer(modifier = Modifier.width(8.dp))
                                ChosenCheck()
                            }
                        }
                    },
                    onClick = {
                        viewModel.showTechnicalInfo = !viewModel.showTechnicalInfo
                        expanded = false
                    }
                )
            }
        }
    }
}

/** The quality choices, as a section of a menu; [onPicked] closes that menu. */
@Composable
fun ColumnScope.QualityMenuItems(viewModel: PlayerViewModel, onPicked: () -> Unit) {
    if (viewModel.qualityMenu.isNotEmpty()) {
        Text(
            text = viewModel.strings.get("quality", "Quality"),
            fontWeight = FontWeight.Bold,
            fontSize = 13.sp,
            color = Color.Gray,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
        )
        viewModel.qualityMenu.forEach { q ->
            DropdownMenuItem(
                text = {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(q.label)
                        if (q.selected) {
                            Spacer(modifier = Modifier.width(8.dp))
                            ChosenCheck()
                        }
                    }
                },
                onClick = {
                    viewModel.selectQuality(q)
                    onPicked()
                }
            )
        }
        HorizontalDivider()
    }
}

/** The chapters, each seeking to its start, as a section of a menu; [onPicked] closes that menu. */
@Composable
fun ColumnScope.ChapterMenuItems(viewModel: PlayerViewModel, onPicked: () -> Unit) {
    if (viewModel.chapters.isNotEmpty()) {
        Text(
            text = viewModel.strings.get("chapters", "Chapters"),
            fontWeight = FontWeight.Bold,
            fontSize = 13.sp,
            color = Color.Gray,
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 6.dp)
        )
        viewModel.chapters.forEachIndexed { i, ch ->
            DropdownMenuItem(
                text = { Text("${ch.name ?: "${i + 1}"} — ${formatTimeSec(ch.startSec)}") },
                onClick = {
                    viewModel.seekTo(ch.startSec)
                    onPicked()
                }
            )
        }
        HorizontalDivider()
    }
}

/** The check beside the chosen entry, in the screen's active color when it provides one. */
@Composable
private fun ChosenCheck() {
    Icon(
        Icons.Default.Check,
        contentDescription = null,
        modifier = Modifier.size(16.dp),
        tint = LocalPlayerActiveColor.current ?: LocalContentColor.current,
    )
}

/** A track's label, with its format and flags on a second line when JS gave some. */
@Composable
private fun TrackRowLabel(label: String, detail: String?) {
    Column {
        Text(label)
        TrackRowText.detailLine(detail)?.let { Text(it, fontSize = 12.sp, color = Color.Gray) }
    }
}
