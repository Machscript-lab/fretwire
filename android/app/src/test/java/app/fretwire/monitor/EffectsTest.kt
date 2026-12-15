package app.fretwire.monitor

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.sin
import org.junit.Assert.assertTrue
import org.junit.Test

class EffectsTest {
    private val sr = 48000

    /** A decaying low E followed by two seconds of silence. */
    private fun run(tone: Tone, amp: Float): FloatArray {
        val fx = tone.create(sr)!!
        return FloatArray(sr * 6) { i ->
            val t = i.toFloat() / sr
            val x = if (t < 4f) amp * exp(-t) * sin(2 * PI.toFloat() * 82.4f * t) else 0f
            fx.process(x)
        }
    }

    @Test
    fun effectsStayBoundedAndAudible() {
        for (tone in listOf(Tone.METAL, Tone.VAPORWAVE)) {
            for (amp in listOf(0.05f, 0.3f, 1f)) {
                val out = run(tone, amp)
                assertTrue("$tone $amp not finite", out.all { it.isFinite() })
                val peak = out.maxOf { abs(it) }
                println("$tone amp=$amp peak=$peak")
                assertTrue("$tone $amp peak $peak", peak in 0.02f..1.5f)
            }
        }
    }

    @Test
    fun effectsGoQuietAfterPlayingStops() {
        for (tone in listOf(Tone.METAL, Tone.VAPORWAVE)) {
            val out = run(tone, 0.3f)
            val tail = out.copyOfRange(out.size - sr / 4, out.size).maxOf { abs(it) }
            println("$tone tail=$tail")
            assertTrue("$tone tail $tail", tail < 0.02f)
        }
    }
}
