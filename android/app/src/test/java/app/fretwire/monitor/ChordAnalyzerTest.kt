package app.fretwire.monitor

import app.fretwire.monitor.ChordAnalyzer.Status
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.random.Random

class ChordAnalyzerTest {
    private val sr = 48000

    /** Plucked-string-ish note: harmonics falling off, slight inharmonicity, decay. */
    private fun note(midi: Double, amp: Double, n: Int, out: DoubleArray, offset: Int = 0, decay: Double = 1.2) {
        val f0 = ChordAnalyzer.midiToFreq(midi)
        for (k in 1..10) {
            val fk = k * f0 * sqrt(1 + 1e-4 * k * k)
            if (fk > sr / 2) break
            val a = amp / k.toDouble().pow(1.1)
            val ph = Random(k).nextDouble() * 2 * PI
            for (i in 0 until n) {
                val t = i.toDouble() / sr
                out[offset + i] += a * exp(-t * decay * (1 + 0.3 * k)) * sin(2 * PI * fk * t + ph)
            }
        }
    }

    private fun strum(
        notes: List<Pair<Double, Double>>, gain: Double = 0.25, noise: Double = 0.0003,
        sustain: Double? = 2.0, atLeast: Boolean = true, clip: Boolean = false,
    ): ChordAnalyzer.Strum {
        val n = 16384
        val buf = DoubleArray(n)
        notes.forEach { (m, a) -> note(m, a * gain, n, buf) }
        val rnd = Random(7)
        var peak = 0.0
        val x = FloatArray(n) { i ->
            var v = buf[i] + noise * (rnd.nextDouble() * 2 - 1)
            if (clip) v = (v * 8).coerceIn(-1.0, 1.0)
            peak = maxOf(peak, kotlin.math.abs(v))
            v.toFloat()
        }
        val peakDb = 20 * kotlin.math.log10(peak * 1.3)
        return ChordAnalyzer.Strum(x, sr, peakDb, 20 * kotlin.math.log10(noise / sqrt(3.0)), sustain, atLeast)
    }

    private fun fails(r: ChordAnalyzer.Report) = r.checks.filter { it.status == Status.FAIL }.map { it.title }
    private fun warns(r: ChordAnalyzer.Report) = r.checks.filter { it.status == Status.WARN }.map { it.title }

    @Test fun cleanG5IsAllGood() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8)), targetPitchClass = 7)
        assertEquals("G5", r.chordName)
        assertEquals(emptyList<String>(), fails(r))
        assertEquals(emptyList<String>(), warns(r))
        assertNull(r.mainProblem)
    }

    @Test fun cleanA5WithOctaveIsAllGood() {
        val r = ChordAnalyzer.analyze(strum(listOf(45.0 to 1.0, 52.0 to 0.8, 57.0 to 0.6), gain = 0.15))
        assertEquals("A5", r.chordName)
        assertNull(r.mainProblem)
    }

    @Test fun missingFifth() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0)), 7)
        assertTrue(fails(r).toString(), "The fifth isn't ringing" in fails(r))
    }

    @Test fun strayOpenBString() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8, 59.0 to 0.7)), 7)
        assertEquals("G5", r.chordName)
        assertTrue(fails(r).toString(), fails(r).any { it.startsWith("An extra note") })
        assertTrue(r.strays.toString(), r.strays.single().startsWith("B3 (open B"))
    }

    @Test fun strayLowEUnderA5StillFindsA5() {
        val r = ChordAnalyzer.analyze(strum(listOf(40.0 to 0.9, 45.0 to 1.0, 52.0 to 0.8)))
        assertEquals("A5", r.chordName)
        assertTrue(r.strays.toString(), r.strays.single().startsWith("E2 (open low E"))
    }

    @Test fun wholeGuitarFlat() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 - 0.35 to 1.0, 50.0 - 0.35 to 0.8)), 7)
        assertTrue(fails(r).toString(), "Out of tune" in fails(r))
    }

    @Test fun slightlyFlatIsWarning() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 - 0.18 to 1.0, 50.0 - 0.18 to 0.8)), 7)
        assertTrue(warns(r).toString(), "Slightly out of tune" in warns(r))
        assertEquals(emptyList<String>(), fails(r))
    }

    @Test fun fifthBentSharp() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.25 to 0.8)), 7)
        assertTrue(warns(r).toString(), "The fifth is sharp" in warns(r))
    }

    @Test fun wrongChord() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8)), targetPitchClass = 9)
        assertEquals("G5", r.chordName)
        assertEquals("Wrong chord", r.mainProblem?.title)
    }

    @Test fun tooQuiet() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8), gain = 0.003, noise = 0.000005), 7)
        assertEquals("Signal too quiet", r.mainProblem?.title)
        assertEquals("G5", r.chordName) // still analysable
    }

    @Test fun clipping() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8), clip = true), 7)
        assertEquals("Signal clipping", r.mainProblem?.title)
    }

    @Test fun shortSustain() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8), sustain = 0.25, atLeast = false), 7)
        assertTrue(fails(r).toString(), "Chord stops too quickly" in fails(r))
    }

    @Test fun noisy() {
        val r = ChordAnalyzer.analyze(strum(listOf(43.0 to 1.0, 50.0 to 0.8), noise = 0.03), 7)
        assertTrue(warns(r).toString(), "Lots of background noise" in warns(r))
    }

    @Test fun silence() {
        val x = FloatArray(16384)
        val r = ChordAnalyzer.analyze(ChordAnalyzer.Strum(x, sr, -120.0, -120.0, null), null)
        assertEquals("No guitar signal", r.mainProblem?.title)
    }

    @Test fun allPowerChordsOnBothStrings() {
        for (root in 40..56) {
            val r = ChordAnalyzer.analyze(strum(listOf(root.toDouble() to 1.0, root + 7.0 to 0.8)), root % 12)
            assertEquals("root $root", ChordAnalyzer.NOTE_NAMES[root % 12] + "5", r.chordName)
            assertNull("root $root: ${r.mainProblem}", r.mainProblem)
        }
    }
}
