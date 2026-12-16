package app.fretwire.monitor

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin
import kotlin.random.Random

class StrumDetectorTest {
    private val sr = 48000

    private fun timeline(seconds: Double, strums: List<Pair<Double, Double>>, noise: Double = 0.0005): FloatArray {
        // strums: (start time, decay rate)
        val n = (seconds * sr).toInt()
        val rnd = Random(3)
        val x = FloatArray(n) { (noise * (rnd.nextDouble() * 2 - 1)).toFloat() }
        for ((start, decay) in strums) {
            val s0 = (start * sr).toInt()
            for (i in s0 until n) {
                val t = (i - s0).toDouble() / sr
                val env = exp(-t * decay)
                var v = 0.0
                for ((f, a) in listOf(98.0 to 0.2, 146.83 to 0.15, 196.0 to 0.08)) v += a * sin(2 * PI * f * t)
                x[i] += (v * env).toFloat()
            }
        }
        return x
    }

    private fun run(x: FloatArray): List<ChordAnalyzer.Strum> {
        val out = mutableListOf<ChordAnalyzer.Strum>()
        val d = StrumDetector(sr) { out += it }
        var i = 0
        while (i < x.size) { val n = minOf(192, x.size - i); d.feed(x.copyOfRange(i, i + n), n); i += n }
        return out
    }

    @Test fun ringingChord() {
        val s = run(timeline(4.0, listOf(1.0 to 0.5))).single()
        assertTrue(s.sustainAtLeast)
        assertTrue("peak ${s.peakDb}", s.peakDb > -12 && s.peakDb < -2)
        assertTrue("noise ${s.noiseDb}", s.noiseDb < -60)
        val r = ChordAnalyzer.analyze(s, 7)
        assertEquals("G5", r.chordName)
        assertEquals(null, r.mainProblem)
    }

    @Test fun chokedChordMeasuresShortSustain() {
        val s = run(timeline(3.0, listOf(1.0 to 15.0))).single()
        val sus = assertNotNull(s.sustainSec).let { s.sustainSec!! }
        assertTrue("sustain $sus", sus in 0.2..0.5)
        assertTrue(!s.sustainAtLeast)
    }

    @Test fun twoStrumsGiveTwoReports() {
        val out = run(timeline(6.0, listOf(1.0 to 1.0, 3.6 to 1.0)))
        assertEquals(2, out.size)
    }

    @Test fun quickRestrumCountsBoth() {
        val out = run(timeline(5.0, listOf(1.0 to 0.5, 2.0 to 0.5)))
        assertEquals(2, out.size)
        assertEquals(null, out[0].sustainSec) // cut short by the re-strum, so sustain unknown
    }
}
