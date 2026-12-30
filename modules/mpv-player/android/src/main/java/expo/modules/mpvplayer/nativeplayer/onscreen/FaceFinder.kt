package expo.modules.mpvplayer.nativeplayer.onscreen

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import org.tensorflow.lite.Interpreter
import java.io.Closeable
import java.io.FileInputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel
import kotlin.math.min

/** Reads the faces of a picture. One picture at a time. */
internal interface FaceReader : Closeable {
    /** Those at least [minHeight] of the picture tall, the tallest first. */
    fun faces(picture: Bitmap, minHeight: Float): List<FaceEmbedding>
}

/**
 * Finds the faces in a picture and turns each into an embedding, all on the device: YuNet finds them, SFace reads
 * them (assets/onscreen, see onscreen/README.md). On the processor: a graphics driver is a gamble across
 * Android devices, and the video needs it.
 */
internal class FaceFinder(context: Context) : FaceReader {
    companion object {
        /** YuNet's input. A picture this size or smaller goes in as it is, a larger one scaled down. */
        const val WIDTH = 960
        const val HEIGHT = 544
        private const val SIDE = 112
        private const val EMBEDDING_SIZE = 128
        private const val CHANNELS = 3
        private const val THREADS = 2
        private val STRIDES = listOf(8, 16, 32)

        /** Where SFace wants the eyes, the nose and the mouth's corners in its square, left to right. */
        val TEMPLATE = floatArrayOf(
            38.2946f, 51.6963f, 73.5318f, 51.5014f, 56.0252f, 71.7366f, 41.5493f, 92.3655f, 70.7299f, 92.2041f,
        )
    }

    private val detector = open(context, "onscreen/yunet.tflite")
    private val embedder = try {
        open(context, "onscreen/sface.tflite")
    } catch (error: Throwable) {
        detector.close()
        throw error
    }

    private val scaled = Bitmap.createBitmap(WIDTH, HEIGHT, Bitmap.Config.ARGB_8888)
    private val square = Bitmap.createBitmap(SIDE, SIDE, Bitmap.Config.ARGB_8888)
    private val row = IntArray(WIDTH)
    private val rowNumbers = FloatArray(WIDTH * CHANNELS)
    private val detectorInput = floats(WIDTH * HEIGHT * CHANNELS)
    private val embedderInput = floats(SIDE * SIDE * CHANNELS)
    private val embedding = floats(EMBEDDING_SIZE)
    private val detectorOutputs = (0 until detector.outputTensorCount).map { index ->
        val (_, squares, size) = detector.getOutputTensor(index).shape()
        DetectorOutput(squares, size, floats(squares * size))
    }
    private val smooth = Paint(Paint.FILTER_BITMAP_FLAG)

    private class DetectorOutput(val squares: Int, val size: Int, val buffer: ByteBuffer) {
        fun read(): FloatArray = FloatArray(squares * size).also { buffer.asFloats().get(it) }
    }

    override fun faces(picture: Bitmap, minHeight: Float): List<FaceEmbedding> =
        find(picture)
            .filter { it.height >= minHeight * picture.height }
            .sortedByDescending { it.height }
            .mapNotNull { read(picture, it) }

    private fun find(picture: Bitmap): List<FoundFace> {
        val scale = min(WIDTH.toFloat() / picture.width, HEIGHT.toFloat() / picture.height)
        // Black where the picture does not reach.
        draw(picture, scaled, Matrix().apply { setScale(scale, scale) })
        // The two models want their colors in opposite orders.
        fill(detectorInput, scaled, Color::blue, Color::green, Color::red)
        detectorOutputs.forEach { it.buffer.rewind() }
        detector.runForMultipleInputsOutputs(
            arrayOf(detectorInput), detectorOutputs.mapIndexed { index, output -> index to output.buffer }.toMap(),
        )
        val grids = STRIDES.map { stride ->
            val columns = WIDTH / stride
            // By shape: the conversion does not keep the outputs in order.
            val outputs = detectorOutputs.filter { it.squares == columns * (HEIGHT / stride) }
            val (first, second) = outputs.filter { it.size == 1 }
            YunetGrid(
                stride, columns, first.read() to second.read(),
                outputs.first { it.size == 4 }.read(), outputs.first { it.size == 10 }.read(),
            )
        }
        return YunetDecoder.faces(grids, scale)
    }

    private fun read(picture: Bitmap, face: FoundFace): FaceEmbedding? {
        val to = Alignment.of(face.points, TEMPLATE) ?: return null
        val matrix = Matrix().apply { setValues(floatArrayOf(to.a, -to.b, to.dx, to.b, to.a, to.dy, 0f, 0f, 1f)) }
        draw(picture, square, matrix)
        fill(embedderInput, square, Color::red, Color::green, Color::blue)
        embedding.rewind()
        embedder.run(embedderInput, embedding)
        return FaceEmbedding(FloatArray(EMBEDDING_SIZE).also { embedding.asFloats().get(it) })
    }

    private fun draw(picture: Bitmap, into: Bitmap, matrix: Matrix) {
        into.eraseColor(Color.BLACK)
        Canvas(into).drawBitmap(picture, matrix, smooth)
    }

    private inline fun fill(input: ByteBuffer, from: Bitmap, first: (Int) -> Int, second: (Int) -> Int, third: (Int) -> Int) {
        input.rewind()
        val numbers = input.asFloatBuffer()
        for (y in 0 until from.height) {
            from.getPixels(row, 0, from.width, 0, y, from.width, 1)
            for (x in 0 until from.width) {
                rowNumbers[x * CHANNELS] = first(row[x]).toFloat()
                rowNumbers[x * CHANNELS + 1] = second(row[x]).toFloat()
                rowNumbers[x * CHANNELS + 2] = third(row[x]).toFloat()
            }
            numbers.put(rowNumbers, 0, from.width * CHANNELS)
        }
    }

    override fun close() {
        detector.close()
        embedder.close()
    }

    private fun open(context: Context, asset: String): Interpreter =
        Interpreter(map(context, asset), Interpreter.Options().setNumThreads(THREADS))

    /** Read from the APK as it is needed: the build leaves .tflite files uncompressed. */
    private fun map(context: Context, asset: String): MappedByteBuffer = context.assets.openFd(asset).use { file ->
        FileInputStream(file.fileDescriptor).use {
            it.channel.map(FileChannel.MapMode.READ_ONLY, file.startOffset, file.declaredLength)
        }
    }
}

private fun floats(count: Int): ByteBuffer = ByteBuffer.allocateDirect(count * Float.SIZE_BYTES).order(ByteOrder.nativeOrder())

private fun ByteBuffer.asFloats() = also { it.rewind() }.asFloatBuffer()
