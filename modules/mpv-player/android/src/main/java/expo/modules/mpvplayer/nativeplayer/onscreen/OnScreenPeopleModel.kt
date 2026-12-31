package expo.modules.mpvplayer.nativeplayer.onscreen

import android.app.ActivityManager
import android.content.Context
import android.graphics.Bitmap
import android.os.Process
import android.os.SystemClock
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import expo.modules.mpvplayer.nativeplayer.OnScreenPersonRecord
import expo.modules.mpvplayer.nativeplayer.ui.RemoteImageLoader
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/** The viewer's choice, from the player's menu, kept on this device. */
internal interface OnScreenPeopleChoice {
    var isEnabled: Boolean
}

/**
 * Who is on screen, while the controls are: a picture a second is looked at, its faces are compared with the
 * portraits of this title's cast, and nobody else can be named. Everything happens on the device, and what is read
 * from a face stays in memory until the player closes. Twin: OnScreenPeopleModel.swift.
 *
 * Main thread, but for [worker], where the faces are read one picture at a time.
 */
internal class OnScreenPeopleModel(
    private val openReader: () -> FaceReader,
    private val loadPortrait: suspend (url: String, headers: Map<String, String>?) -> Bitmap?,
    private val choice: OnScreenPeopleChoice,
    private val worker: ExecutorService,
    private val clockMs: () -> Long = SystemClock::elapsedRealtime,
) {
    /** Those to show, by the film's clock. */
    var listed by mutableStateOf<List<OnScreenPersonRecord>>(emptyList())
        private set

    /** The menu offers it: this title has a cast to recognize, and this device can, and quickly enough. */
    val canName: Boolean get() = people.isNotEmpty() && !isUnfit
    var isEnabled by mutableStateOf(choice.isEnabled)
        private set

    /** Set by the player: a copy of the picture on screen, whether it is the one [position] speaks of, and where. */
    var picture: suspend () -> Bitmap? = { null }
    var isSettled: () -> Boolean = { false }
    var position: () -> Double = { 0.0 }

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)
    private val reading = worker.asCoroutineDispatcher()
    private var reader: FaceReader? = null

    private var itemId: String? = null
    private var people by mutableStateOf<List<OnScreenPersonRecord>>(emptyList())
    private var headers: Map<String, String>? = null
    private var portraits: List<Portrait> = emptyList()
    /** Whose portrait arrived and shows no face: another try would not change it. */
    private val faceless = mutableSetOf<String>()
    private var portraitLoad: Job? = null
    /** A load went through the whole cast and got some of it: the kept pictures can be looked at. */
    private var hasPortraits = false
    private var hasReadPortrait = false
    private val portraitTimes = mutableListOf<Long>()
    private var isUnfit by mutableStateOf(wasUnfit)

    private val tracker = OnScreenTracker()
    private var looks: Job? = null
    /** Asks for a look before the next is due; the one under way ends first. */
    private val hurry = Channel<Unit>(Channel.CONFLATED)
    private var isShown = false
    /** The last seconds under hidden controls, not looked at yet. */
    private var recent: List<Pair<Bitmap, Double>> = emptyList()
    private var lastPicture: Bitmap? = null
    private var lastPosition = 0.0
    /** What a look was started for: one that lands after a new item, or after the names went off, is dropped. */
    private var generation = 0

    /**
     * The cast of what plays. The same title again (a new quality or track) keeps who was seen, and the same cast in
     * another title, whose characters may differ, keeps the portraits.
     */
    fun setPeople(newPeople: List<OnScreenPersonRecord>, newItemId: String?, headers: Map<String, String>?) {
        this.headers = headers
        val isSameCast = newPeople.map { it.id } == people.map { it.id }
        val isSameItem = newItemId == itemId
        people = newPeople
        itemId = newItemId
        if (isSameCast && isSameItem) return
        forgetSeen()
        if (isSameCast) return
        cancelPortraitLoad()
        portraits = emptyList()
        faceless.clear()
        looks?.cancel()
        looks = null
        if (people.isEmpty() || isUnfit) return
        if (isShown) loadPortraits()
        looks = scope.launch {
            while (isActive) {
                look()
                withTimeoutOrNull(OnScreenConstants.INTERVAL_MS) { hurry.receive() }
            }
        }
    }

    /** Off, nothing is copied, looked at or loaded. */
    fun toggle() {
        isEnabled = !isEnabled
        choice.isEnabled = isEnabled
        forgetSeen()
        if (!isEnabled) cancelPortraitLoad()
        if (!isEnabled || !isShown) return
        loadPortraits()
        lookNow()
    }

    /** The controls came up, or went. */
    fun setControlsShown(shown: Boolean) {
        if (shown == isShown) return
        isShown = shown
        if (!shown) return
        loadPortraits()
        // It may have been copied a moment ago, under hidden controls, and not looked at.
        lastPicture = null
        lookNow()
    }

    /** The very picture on screen, at once: on a pause, and as the controls come up. */
    fun lookNow() {
        if (isShown) hurry.trySend(Unit)
    }

    /** The player closes. */
    fun stop() {
        scope.cancel()
        people = emptyList()
        listed = emptyList()
        recent = emptyList()
        lastPicture = null
        // Behind the picture being read, if there is one.
        worker.execute {
            reader?.close()
            reader = null
        }
        worker.shutdown()
    }

    private fun forgetSeen() {
        generation += 1
        tracker.clear()
        lastPicture = null
        recent = emptyList()
        listed = emptyList()
    }

    private suspend fun look() {
        refresh()
        if (!isEnabled || isUnfit || !isSettled()) return
        val generation = generation
        val position = position()
        val copy = picture() ?: return
        // A seek or another film began while it was copied: it is not from where the film is now.
        if (generation != this.generation || !isSettled()) return
        // Once per picture while paused. A still that plays on is seen again, or its names would run out.
        if (position != lastPosition || lastPicture?.sameAs(copy) != true) {
            lastPosition = position
            if (!isShown) {
                // Under hidden controls no face is looked for: the last seconds are only kept.
                lastPicture = copy
                recent = (recent + (copy to position)).takeLast(KEPT_PICTURES)
                return
            }
            if (portraits.isNotEmpty()) {
                lastPicture = copy
                see(copy, position)
            }
        }
        lookAtRecent()
    }

    /**
     * Whoever left the picture just before a pause is likely who it was made for. The first time in a title the
     * portraits are still loading then, and the pictures wait for them.
     */
    private suspend fun lookAtRecent() {
        while (isShown && hasPortraits && recent.isNotEmpty()) {
            val (picture, position) = recent.first()
            recent = recent.drop(1)
            see(picture, position)
        }
    }

    private suspend fun see(picture: Bitmap, position: Double) {
        val generation = generation
        val portraits = portraits
        val found = withContext(reading) { matchFaces(facesIn(picture).orEmpty(), portraits) }
        if (generation != this.generation) return
        tracker.saw(found, position, now = position())
        refresh()
    }

    private fun refresh() {
        val now = tracker.listed(position())
            .mapNotNull { id -> people.firstOrNull { it.id == id } }
            .take(OnScreenConstants.MAX_SHOWN)
        if (now.map { it.id } != listed.map { it.id }) listed = now
    }

    /**
     * As the controls come up, for whoever is missing: a portrait that failed to load or to be read is asked for
     * again the next time, one that shows no face is not.
     */
    private fun loadPortraits() {
        if (!isEnabled || isUnfit || portraitLoad?.isActive == true || people.isEmpty()) return
        val missing = people.filter { person -> person.id !in faceless && portraits.none { it.id == person.id } }
        val headers = headers
        portraitLoad = scope.launch {
            var failed = false
            for (group in missing.chunked(PORTRAITS_AT_ONCE)) {
                val images = group.map { person -> async { person.id to loadPortrait(person.imageUrl, headers) } }
                for (image in images) {
                    val (id, portrait) = image.await()
                    if (portrait == null || !readPortrait(id, portrait)) failed = true
                    if (isUnfit) return@launch
                }
            }
            hasPortraits = !failed || portraits.isNotEmpty()
            lookNow()
        }
    }

    /** False when it could not be read, which says nothing about a face. */
    private suspend fun readPortrait(id: String, image: Bitmap): Boolean {
        val (faces, time) = withContext(reading) {
            val start = clockMs()
            facesIn(image) to clockMs() - start
        }
        if (hasNoModels) turnOffForGood("its models cannot be loaded")
        if (faces == null) return false
        val face = faces.firstOrNull()
        if (face == null) {
            faceless += id
            return true
        }
        portraits = portraits + Portrait(id, face)
        // The paused picture may hold them: look at it again.
        lastPicture = null
        timePortrait(time)
        return true
    }

    private fun timePortrait(time: Long) {
        if (!hasReadPortrait) {
            hasReadPortrait = true
            return
        }
        if (portraitTimes.size == OnScreenConstants.TIMED_PORTRAITS) return
        portraitTimes += time
        if (portraitTimes.size < OnScreenConstants.TIMED_PORTRAITS) return
        val usual = portraitTimes.sorted()[portraitTimes.size / 2]
        Log.i(TAG, "A portrait takes $usual ms")
        if (usual > OnScreenConstants.MAX_PORTRAIT_MS) turnOffForGood("too slow a device")
    }

    private fun cancelPortraitLoad() {
        portraitLoad?.cancel()
        portraitLoad = null
        hasPortraits = false
    }

    /** Until the app starts again, and out of the menu. */
    private fun turnOffForGood(reason: String) {
        Log.w(TAG, "Who is on screen is off: $reason")
        wasUnfit = true
        isUnfit = true
        forgetSeen()
        looks?.cancel()
        looks = null
    }

    /** On [worker]. Null when the picture could not be read. */
    private fun facesIn(picture: Bitmap): List<FaceEmbedding>? {
        if (hasNoModels) return null
        val reader = reader ?: try {
            openReader().also { reader = it }
        } catch (error: Throwable) {
            // The models or their library cannot be loaded, which another try would not change.
            hasNoModels = true
            Log.w(TAG, "The models cannot be loaded", error)
            return null
        }
        return try {
            reader.faces(picture, OnScreenConstants.MIN_FACE_HEIGHT)
        } catch (error: Exception) {
            Log.w(TAG, "A picture could not be read", error)
            null
        }
    }

    @Volatile private var hasNoModels = false

    companion object {
        private const val TAG = "OnScreenPeople"
        private const val PORTRAITS_AT_ONCE = 4
        private const val KEPT_PICTURES = (OnScreenConstants.HOLD_SEC * 1_000 / OnScreenConstants.INTERVAL_MS).toInt()

        /** Found out once, and true for every title after. */
        internal var wasUnfit = false

        /** Null on a device sold as short of memory: the models take some 80 MB while the player is open. */
        fun of(context: Context): OnScreenPeopleModel? {
            val memory = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            if (memory?.isLowRamDevice != false) return null
            val app = context.applicationContext
            val images = RemoteImageLoader.of(app)
            return OnScreenPeopleModel(
                openReader = { FaceFinder(app) },
                loadPortrait = images::load,
                choice = StoredChoice(app),
                worker = Executors.newSingleThreadExecutor { work ->
                    Thread({
                        // Behind the threads that decode and draw the film.
                        Process.setThreadPriority(WORKER_PRIORITY)
                        work.run()
                    }, "on-screen-people")
                },
            )
        }

        /** Between a normal thread and a background one, which Android keeps on the slowest cores. */
        private const val WORKER_PRIORITY = 5
    }

    private class StoredChoice(context: Context) : OnScreenPeopleChoice {
        private val stored = context.getSharedPreferences("native_player", Context.MODE_PRIVATE)
        override var isEnabled: Boolean
            get() = stored.getBoolean(KEY, true)
            set(value) = stored.edit().putBoolean(KEY, value).apply()

        private companion object {
            const val KEY = "onScreenPeople"
        }
    }
}
