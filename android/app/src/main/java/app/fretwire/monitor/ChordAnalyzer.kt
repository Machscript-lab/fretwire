package app.fretwire.monitor

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.log2
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Figures out what's wrong with a strummed power chord. Pure Kotlin, no Android, so it can be unit tested.
 *
 * A power chord is a root plus a fifth (7 semitones up), sometimes with the root's octave on top.
 * Everything else that rings is a "stray" note (usually an open string that wasn't muted).
 */
object ChordAnalyzer {

    val NOTE_NAMES = arrayOf("C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B")

    private val OPEN_STRINGS = listOf(
        40 to "low E (6th)", 45 to "A (5th)", 50 to "D (4th)",
        55 to "G (3rd)", 59 to "B (2nd)", 64 to "high E (1st)"
    )

    enum class Status { OK, WARN, FAIL }

    data class Check(val status: Status, val title: String, val detail: String)

    data class Peak(val freq: Double, val db: Double)

    data class Strum(
        /** Analysis window, starting shortly after the attack. */
        val samples: FloatArray,
        val sampleRate: Int,
        /** Loudest sample of the strum, dBFS. */
        val peakDb: Double,
        /** Background level before the strum (RMS), dBFS. */
        val noiseDb: Double,
        /** Seconds for the chord to fade by 20 dB, or null if it was still ringing / cut by a new strum. */
        val sustainSec: Double?,
        /** True if the chord was still ringing when we stopped watching. */
        val sustainAtLeast: Boolean = false,
    )

    data class Report(
        val chordName: String?,
        val rootLabel: String?,
        val fifthLabel: String?,
        val strays: List<String>,
        val checks: List<Check>,
    ) {
        /** The most important problem, or null if everything looks good. */
        val mainProblem: Check? get() =
            checks.firstOrNull { it.status == Status.FAIL } ?: checks.firstOrNull { it.status == Status.WARN }
    }

    fun midiToFreq(m: Double) = 440.0 * 2.0.pow((m - 69) / 12.0)
    fun freqToMidi(f: Double) = 69 + 12 * log2(f / 440.0)
    fun cents(f: Double, ref: Double) = 1200 * log2(f / ref)
    fun noteName(midi: Int) = NOTE_NAMES[((midi % 12) + 12) % 12] + (midi / 12 - 1)

    /**
     * @param targetPitchClass 0..11 (C..B) for the chord Yousician is asking for, or null for "any".
     */
    fun analyze(strum: Strum, targetPitchClass: Int? = null): Report {
        val checks = mutableListOf<Check>()

        // ---- Level ----
        val level = when {
            strum.peakDb < -36 -> Check(Status.FAIL, "Signal too quiet",
                "Your strum peaked at ${db(strum.peakDb)}. Turn up the gain knob on the iRig until strums reach about −12 dB. Very quiet input is a common reason chords aren't recognized.")
            strum.peakDb < -24 -> Check(Status.WARN, "Signal a bit quiet",
                "Your strum peaked at ${db(strum.peakDb)}. Turning the iRig gain up a little (aim for about −12 dB) gives the detector more to work with.")
            strum.peakDb > -1.0 -> Check(Status.FAIL, "Signal clipping",
                "Your strum hits the maximum level (${db(strum.peakDb)}). Clipping adds fake notes that confuse chord detection. Turn the iRig gain down until strums peak around −12 dB.")
            else -> Check(Status.OK, "Input level good", "Strum peak ${db(strum.peakDb)}.")
        }
        checks += level
        if (strum.peakDb < -55) {
            return Report(null, null, null, emptyList(), listOf(
                Check(Status.FAIL, "No guitar signal",
                    "Almost nothing is coming in. Check the guitar cable, the guitar's volume knob, and the iRig gain.")
            ))
        }

        // ---- Spectrum ----
        val peaks = findPeaks(strum.samples, strum.sampleRate)
        if (peaks.isEmpty()) {
            checks.add(0, Check(Status.FAIL, "No clear notes",
                "The sound didn't contain clear pitches. Strum firmly and let the chord ring."))
            return Report(null, null, null, emptyList(), checks)
        }
        val maxDb = peaks.maxOf { it.db }
        fun peakNear(f: Double, tolCents: Double, minRel: Double) = peaks
            .filter { abs(cents(it.freq, f)) <= tolCents && it.db >= maxDb - minRel }
            .maxByOrNull { it.db }

        // ---- Root ----
        val candidates = peaks.filter { it.freq in 70.0..360.0 && it.db >= maxDb - 28 }
        fun hasFifth(p: Peak) = peakNear(p.freq * 2.0.pow(7 / 12.0), 45.0, 32.0) != null
        fun pc(f: Double) = ((freqToMidi(f).roundToInt() % 12) + 12) % 12
        val targetRoot = targetPitchClass?.let { t -> candidates.firstOrNull { pc(it.freq) == t } }
        val autoRoot = candidates.firstOrNull { hasFifth(it) } ?: candidates.firstOrNull()
        val rootPeak = targetRoot ?: autoRoot
        if (rootPeak == null) {
            checks.add(0, Check(Status.FAIL, "No low root note",
                "Couldn't find the chord's low note. Power chords are played on the thick strings: make sure the root string is ringing."))
            return Report(null, null, null, emptyList(), checks)
        }
        val rootFreq = refine(peaks, rootPeak.freq)
        val rootMidi = freqToMidi(rootFreq).roundToInt()
        val chordName = NOTE_NAMES[rootMidi.mod(12)] + "5"

        if (targetPitchClass != null && targetRoot == null) {
            checks.add(1, Check(Status.FAIL, "Wrong chord",
                "You're playing $chordName but the target is ${NOTE_NAMES[targetPitchClass]}5. Check which fret your index finger is on, and which string it's on."))
        }

        // ---- Fifth ----
        val fifthExpected = rootFreq * 2.0.pow(7 / 12.0)
        val fifthPeak = peakNear(fifthExpected, 45.0, 32.0)
        val fifthFreq = fifthPeak?.let { refine(peaks, it.freq) }
        if (fifthPeak == null) {
            checks += Check(Status.FAIL, "The fifth isn't ringing",
                "Only the root (${noteName(rootMidi)}) is sounding. The second note of the power chord (${noteName(rootMidi + 7)}) is missing or muted. Press your ring finger down firmly just behind the fret, two frets up on the next thinner string, and make sure your pick hits both strings.")
        } else {
            val rel = fifthPeak.db - rootPeak.db
            if (rel < -22) {
                checks += Check(Status.WARN, "The fifth is very weak",
                    "${noteName(rootMidi + 7)} is ${(-rel).roundToInt()} dB quieter than the root. Press it down more firmly and strum through both strings evenly.")
            } else {
                checks += Check(Status.OK, "Root and fifth both ringing", "${noteName(rootMidi)} + ${noteName(rootMidi + 7)}.")
            }
        }

        // ---- Tuning ----
        val rootCents = cents(rootFreq, midiToFreq(rootMidi.toDouble()))
        val tuning = when {
            abs(rootCents) > 25 -> Check(Status.FAIL, "Out of tune",
                "Your root note is ${centsText(rootCents)}. Tune your guitar (use the tuner in Fretwire or Yousician) and try again. Badly tuned strings can make the chord read as the wrong notes.")
            abs(rootCents) > 12 -> Check(Status.WARN, "Slightly out of tune",
                "Your root note is ${centsText(rootCents)}. A quick retune may help.")
            else -> Check(Status.OK, "In tune", "Root is ${centsText(rootCents)}.")
        }
        checks += tuning
        if (fifthFreq != null) {
            val intervalErr = cents(fifthFreq, rootFreq) - 700
            if (abs(intervalErr) > 15) {
                val dir = if (intervalErr > 0) "sharp" else "flat"
                val hint = if (intervalErr > 0)
                    "You may be pressing that string too hard or pushing it sideways (bending it sharp), or that string is out of tune."
                else "That string is probably tuned low."
                checks += Check(Status.WARN, "The fifth is $dir",
                    "${noteName(rootMidi + 7)} is ${abs(intervalErr).roundToInt()} cents $dir compared with the root. $hint")
            }
        }

        // ---- Stray notes ----
        val chordFreqs = listOfNotNull(rootFreq, fifthFreq)
        fun explained(f: Double, bases: List<Double>) = bases.any { b ->
            (1..12).any { k -> abs(cents(f, b * k)) < 35 }
        }
        val strayBases = mutableListOf<Double>()
        for (p in peaks.sortedBy { it.freq }) {
            if (p.db < maxDb - 20 || p.freq < 70) continue
            if (explained(p.freq, chordFreqs)) continue
            if (explained(p.freq, strayBases)) continue // a harmonic of a stray we already reported
            strayBases += p.freq
        }
        val strayLabels = strayBases.map { f ->
            val m = freqToMidi(f).roundToInt()
            val open = OPEN_STRINGS.firstOrNull { (om, _) -> abs(cents(f, midiToFreq(om.toDouble()))) < 40 }
            if (open != null) "${noteName(m)} (open ${open.second} string?)" else noteName(m)
        }
        if (strayLabels.isNotEmpty()) {
            val anyOpen = strayLabels.any { it.contains("open") }
            checks += Check(Status.FAIL,
                if (strayLabels.size == 1) "An extra note is ringing" else "Extra notes are ringing",
                "Besides the chord, I hear: ${strayLabels.joinToString(", ")}. " +
                        (if (anyOpen) "Mute the strings you're not playing: rest the underside of your index finger lightly on the thinner strings, and touch the thicker strings with your thumb or the tip of your index finger. "
                        else "A finger may be touching a neighbouring string, or another string is ringing. ") +
                        "Extra notes can turn a power chord into a different chord for the detector."
            )
        } else {
            checks += Check(Status.OK, "No stray strings", "Only the chord's notes are ringing.")
        }

        // ---- Sustain ----
        val s = strum.sustainSec
        when {
            s == null -> {}
            strum.sustainAtLeast -> checks += Check(Status.OK, "Rings out well", "Still ringing after ${"%.1f".format(s)} s.")
            s < 0.35 -> checks += Check(Status.FAIL, "Chord stops too quickly",
                "It faded in ${"%.2f".format(s)} s. Keep pressing until the next chord, and don't let your strumming hand or palm rest on the strings. A chord that is cut off early is hard to detect.")
            s < 0.8 -> checks += Check(Status.WARN, "Short sustain",
                "It faded in ${"%.2f".format(s)} s. Try holding the chord down a bit longer.")
            else -> checks += Check(Status.OK, "Rings out well", "Faded after ${"%.1f".format(s)} s.")
        }

        // ---- Noise ----
        val snr = strum.peakDb - strum.noiseDb
        when {
            strum.noiseDb > -40 -> checks += Check(Status.WARN, "Lots of background noise",
                "With nothing playing, the input sits at ${db(strum.noiseDb)}. That's loud hum or buzz. Turn the guitar's volume knob fully up and the iRig gain down a bit, move away from chargers, monitors and lights, and try another cable.")
            snr < 25 -> checks += Check(Status.WARN, "Chord barely louder than the noise",
                "The chord is only ${snr.roundToInt()} dB above the background. Strum harder or raise the iRig gain.")
            else -> checks += Check(Status.OK, "Quiet background", "Noise at ${db(strum.noiseDb)}.")
        }

        val rootLabel = "${noteName(rootMidi)} ${centsText(rootCents)}"
        val fifthLabel = fifthFreq?.let {
            val m = freqToMidi(it).roundToInt()
            "${noteName(m)} ${centsText(cents(it, midiToFreq(m.toDouble())))}"
        }
        // Problems first, worst first; OKs after.
        val ordered = checks.filter { it.status == Status.FAIL } +
                checks.filter { it.status == Status.WARN } +
                checks.filter { it.status == Status.OK }
        return Report(chordName, rootLabel, fifthLabel, strayLabels, ordered)
    }

    /** Sharpen a note's frequency using its first few harmonics (weighted by strength). */
    private fun refine(peaks: List<Peak>, f0: Double): Double {
        var sumW = 0.0
        var sum = 0.0
        for (k in 1..4) {
            val p = peaks.filter { abs(cents(it.freq, f0 * k)) < 30 }.maxByOrNull { it.db } ?: continue
            val w = 10.0.pow(p.db / 20)
            sum += w * p.freq / k
            sumW += w
        }
        return if (sumW > 0) sum / sumW else f0
    }

    /** Spectral peaks between 60 Hz and 2 kHz, within 40 dB of the loudest. */
    fun findPeaks(x: FloatArray, sampleRate: Int): List<Peak> {
        var n = 1
        while (n * 2 <= x.size) n *= 2
        val re = DoubleArray(n)
        val im = DoubleArray(n)
        for (i in 0 until n) re[i] = x[i] * (0.5 - 0.5 * cos(2 * PI * i / (n - 1)))
        fft(re, im)
        val half = n / 2
        val db = DoubleArray(half) { i -> 10 * log10(re[i] * re[i] + im[i] * im[i] + 1e-20) }
        val lo = (60.0 * n / sampleRate).toInt().coerceAtLeast(3)
        val hi = (2000.0 * n / sampleRate).toInt().coerceAtMost(half - 3)
        var max = -1e9
        for (i in lo..hi) if (db[i] > max) max = db[i]
        val out = mutableListOf<Peak>()
        for (i in lo..hi) {
            val v = db[i]
            if (v < max - 40) continue
            if (v <= db[i - 1] || v < db[i + 1] || v <= db[i - 2] || v < db[i + 2]) continue
            val a = db[i - 1]; val c = db[i + 1]
            val denom = a - 2 * v + c
            val p = if (denom != 0.0) 0.5 * (a - c) / denom else 0.0
            val f = (i + p) * sampleRate / n
            val height = v - 0.25 * (a - c) * p
            out += Peak(f, height)
        }
        // Normalise so the loudest peak is 0 dB.
        val top = out.maxOfOrNull { it.db } ?: return out
        return out.map { Peak(it.freq, it.db - top) }
    }

    private fun fft(re: DoubleArray, im: DoubleArray) {
        val n = re.size
        var j = 0
        for (i in 1 until n) {
            var bit = n shr 1
            while (j and bit != 0) { j = j xor bit; bit = bit shr 1 }
            j = j xor bit
            if (i < j) {
                var t = re[i]; re[i] = re[j]; re[j] = t
                t = im[i]; im[i] = im[j]; im[j] = t
            }
        }
        var len = 2
        while (len <= n) {
            val ang = -2 * PI / len
            val wr = cos(ang); val wi = sin(ang)
            var i = 0
            while (i < n) {
                var cr = 1.0; var ci = 0.0
                for (k in 0 until len / 2) {
                    val ar = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci
                    val ai = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr
                    re[i + k + len / 2] = re[i + k] - ar
                    im[i + k + len / 2] = im[i + k] - ai
                    re[i + k] += ar
                    im[i + k] += ai
                    val ncr = cr * wr - ci * wi
                    ci = cr * wi + ci * wr
                    cr = ncr
                }
                i += len
            }
            len = len shl 1
        }
    }

    private fun db(v: Double) = "${v.roundToInt()} dB"
    private fun centsText(c: Double): String {
        val r = c.roundToInt()
        return when {
            r == 0 -> "in tune"
            r > 0 -> "$r cents sharp"
            else -> "${-r} cents flat"
        }
    }
}
