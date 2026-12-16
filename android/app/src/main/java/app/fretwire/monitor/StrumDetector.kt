package app.fretwire.monitor

import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max

/**
 * Watches a stream of audio for strums. For each strum it captures an analysis window
 * (starting just after the attack), the background noise before it, the peak level,
 * and how long the chord takes to fade by 20 dB. Pure Kotlin, so it can be unit tested.
 */
class StrumDetector(
    private val sampleRate: Int,
    private val onStrum: (ChordAnalyzer.Strum) -> Unit,
) {
    private val block = 256
    private val windowSize = 16384
    private val skip = (0.06 * sampleRate).toInt()
    private val attack = (0.3 * sampleRate).toInt()
    private val maxWatch = (2.5 * sampleRate).toInt()

    private val pending = FloatArray(block)
    private var pendingN = 0
    /** Recent block powers; their mean is a level that's steady even for low notes. */
    private val powers = ArrayDeque<Double>()

    /** Background level, RMS dBFS (tracks quiet moments). */
    @Volatile var floorDb = Double.NaN
        private set
    /** Current level, RMS dBFS. */
    @Volatile var levelDb = -100.0
        private set
    /** True between a strum and its report. */
    @Volatile var listening = false
        private set

    private var capture = FloatArray(windowSize)
    private var captured = 0
    private var sinceOnset = 0
    private var peakSample = 0f
    private var peakRms = -100.0
    private var noiseAtOnset = -100.0
    private var sustain: Double? = null

    fun feed(x: FloatArray, n: Int) {
        var i = 0
        while (i < n) {
            val take = minOf(block - pendingN, n - i)
            System.arraycopy(x, i, pending, pendingN, take)
            pendingN += take
            i += take
            if (pendingN == block) {
                processBlock(pending)
                pendingN = 0
            }
        }
    }

    private fun processBlock(b: FloatArray) {
        var sum = 0.0
        for (v in b) sum += v * v
        val power = sum / b.size
        val db = 10 * log10(power + 1e-12)
        // Rise of this block over the smoothed level before it: big jump = new strum.
        val prevSmooth = if (powers.isEmpty()) db else 10 * log10(powers.average() + 1e-12)
        val rise = db - prevSmooth
        powers.addLast(power)
        if (powers.size > 8) powers.removeFirst()
        val smooth = 10 * log10(powers.average() + 1e-12)
        levelDb = smooth

        if (listening) {
            for (v in b) {
                if (sinceOnset < attack) peakSample = max(peakSample, abs(v))
                if (sinceOnset >= skip && captured < windowSize) capture[captured++] = v
                sinceOnset++
            }
            if (sinceOnset <= attack) {
                peakRms = max(peakRms, smooth)
            } else {
                val restrum = rise > 6 && db > peakRms - 12
                if (restrum) {
                    if (captured == windowSize) finish(cut = true)
                    listening = false
                    startStrum()
                } else if (sustain == null && smooth < peakRms - 20) {
                    sustain = sinceOnset.toDouble() / sampleRate
                }
            }
            if (listening) {
                val done = sustain != null || sinceOnset >= maxWatch
                if (done) {
                    if (captured < windowSize) capture.fill(0f, captured, windowSize)
                    captured = windowSize
                    finish(cut = false)
                }
            }
        } else {
            floorDb = when {
                floorDb.isNaN() || smooth < floorDb -> smooth
                else -> floorDb + 0.01 // creep up slowly while it's quiet
            }
            if (powers.size >= 4 && db > floorDb + 15 && db > -62 && rise > 8) startStrum()
        }
    }

    private fun startStrum() {
        listening = true
        capture = FloatArray(windowSize)
        captured = 0
        sinceOnset = 0
        peakSample = 0f
        peakRms = -100.0
        sustain = null
        noiseAtOnset = if (floorDb.isNaN()) -100.0 else floorDb
    }

    private fun finish(cut: Boolean) {
        listening = false
        val s = sustain
        val stillRinging = !cut && s == null
        onStrum(
            ChordAnalyzer.Strum(
                samples = capture,
                sampleRate = sampleRate,
                peakDb = 20 * log10(peakSample.toDouble() + 1e-9),
                noiseDb = noiseAtOnset,
                sustainSec = when {
                    s != null -> s
                    stillRinging -> sinceOnset.toDouble() / sampleRate
                    else -> null
                },
                sustainAtLeast = stillRinging,
            )
        )
        // After a report, don't treat the tail of this chord as the noise floor.
        floorDb = minOf(if (floorDb.isNaN()) noiseAtOnset else floorDb, noiseAtOnset)
    }
}
