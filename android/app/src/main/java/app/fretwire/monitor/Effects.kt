package app.fretwire.monitor

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.tanh

/**
 * Guitar tones for the headphone monitor. They only shape the samples this app
 * plays back; other apps record the input themselves and get the dry guitar.
 */
enum class Tone(val label: String, val short: String) {
    CLEAN("Clean", "CLEAN"),
    METAL("Classic heavy metal", "METAL"),
    VAPORWAVE("Vaporwave synth", "VAPOR");

    fun next() = entries[(ordinal + 1) % entries.size]

    /** A fresh processor with empty filters and echoes, or null for the untouched signal. */
    fun create(sampleRate: Int): Effect? = when (this) {
        CLEAN -> null
        METAL -> Metal(sampleRate)
        VAPORWAVE -> Vaporwave(sampleRate)
    }
}

interface Effect {
    fun process(x: Float): Float
}

/** High-gain amp: gate, tightened input, two clipping stages, scooped mids, speaker rolloff. */
private class Metal(sr: Int) : Effect {
    private val gate = Gate(sr)
    private val tight = Biquad.highPass(sr, 110f)
    private val push = Biquad.peak(sr, 900f, 0.8f, 7f)
    private val between = Biquad.highPass(sr, 90f)
    private val fizz = Biquad.lowPass(sr, 7500f)
    private val low = Biquad.peak(sr, 110f, 0.9f, 4f)
    private val scoop = Biquad.peak(sr, 600f, 0.9f, -7f)
    private val bite = Biquad.peak(sr, 2600f, 1f, 4f)
    private val cab1 = Biquad.lowPass(sr, 5000f)
    private val cab2 = Biquad.lowPass(sr, 5500f)

    override fun process(x: Float): Float {
        val open = gate.gain(x)
        var y = push.process(tight.process(x))
        // The offset makes the two halves clip differently, like a tube stage.
        y = tanh(y * 25f + 0.2f) - tanh(0.2f)
        y = between.process(y)
        y = tanh(fizz.process(y) * 4f)
        y = bite.process(scoop.process(low.process(y)))
        return cab2.process(cab1.process(y)) * open * 0.35f
    }
}

/** Square-wave fuzz with a sub-octave into a sweeping filter, then chorus and long echoes. */
private class Vaporwave(private val sr: Int) : Effect {
    private val gate = Gate(sr)
    private val input = Biquad.highPass(sr, 80f)
    private val pitch = Biquad.lowPass(sr, 300f)
    private var armed = true
    private var sub = 1f
    private var env = 0f
    private val release = exp(-1f / (0.12f * sr))
    private var low = 0f
    private var band = 0f

    private val chorus = FloatArray(sr / 20)
    private var chorusPos = 0
    private var lfo = 0.0
    private val lfoStep = 2 * PI * 0.45 / sr

    private val echo = FloatArray(sr * 42 / 100)
    private var echoPos = 0
    private val echoTone = Biquad.lowPass(sr, 2200f)

    override fun process(x: Float): Float {
        val open = gate.gain(x)
        val dry = input.process(x)
        env = maxOf(abs(dry), env * release)

        // Flip on every upward zero crossing of the fundamental: one octave down.
        val f = pitch.process(dry)
        if (armed && f > 0.01f) {
            sub = -sub
            armed = false
        } else if (f < -0.01f) {
            armed = true
        }

        // Fuzz follows the picking envelope so notes still swell and die away.
        val level = minOf(env * 3f, 0.7f)
        val voice = (tanh(dry * 30f) * 0.75f + sub * 0.35f) * level * open

        // Resonant filter that opens the harder you pick.
        val cutoff = 350f + 3200f * minOf(env * 4f, 1f)
        val k = 2f * sin((PI * cutoff / sr).toFloat())
        low += k * band
        band += k * (voice - low - 0.45f * band)
        val synth = low

        chorus[chorusPos] = synth
        val a = tap(chorus, chorusPos, sr * (0.012f + 0.004f * sin(lfo).toFloat()))
        val b = tap(chorus, chorusPos, sr * (0.019f + 0.005f * cos(lfo * 0.73).toFloat()))
        chorusPos = (chorusPos + 1) % chorus.size
        lfo += lfoStep
        val wide = synth * 0.6f + (a + b) * 0.45f

        val repeat = echo[echoPos]
        echo[echoPos] = wide + echoTone.process(repeat) * 0.45f
        echoPos = (echoPos + 1) % echo.size
        return (wide + repeat * 0.4f) * 0.6f
    }

    private fun tap(buf: FloatArray, pos: Int, delay: Float): Float {
        var at = pos - delay
        if (at < 0) at += buf.size
        val i = at.toInt() % buf.size
        val frac = at - at.toInt()
        return buf[i] + (buf[(i + 1) % buf.size] - buf[i]) * frac
    }
}

/** Fades out string noise and hum between notes, which high gain would otherwise blow up. */
private class Gate(sr: Int) {
    private var env = 0f
    private var g = 0f
    private val release = exp(-1f / (0.08f * sr))
    private val smooth = 1f - exp(-1f / (0.004f * sr))

    fun gain(x: Float): Float {
        env = maxOf(abs(x), env * release)
        val target = ((env - 0.004f) / 0.008f).coerceIn(0f, 1f)
        g += (target - g) * smooth
        return g
    }
}

/** Standard RBJ cookbook filter. */
private class Biquad(b0: Double, b1: Double, b2: Double, a0: Double, a1: Double, a2: Double) {
    private val c0 = (b0 / a0).toFloat()
    private val c1 = (b1 / a0).toFloat()
    private val c2 = (b2 / a0).toFloat()
    private val d1 = (a1 / a0).toFloat()
    private val d2 = (a2 / a0).toFloat()
    private var z1 = 0f
    private var z2 = 0f

    fun process(x: Float): Float {
        val y = c0 * x + z1
        z1 = c1 * x - d1 * y + z2
        z2 = c2 * x - d2 * y
        return y
    }

    companion object {
        private const val Q = 0.707f

        fun lowPass(sr: Int, hz: Float): Biquad {
            val w = 2 * PI * hz / sr
            val al = sin(w) / (2 * Q)
            val c = cos(w)
            return Biquad((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al)
        }

        fun highPass(sr: Int, hz: Float): Biquad {
            val w = 2 * PI * hz / sr
            val al = sin(w) / (2 * Q)
            val c = cos(w)
            return Biquad((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al)
        }

        fun peak(sr: Int, hz: Float, q: Float, db: Float): Biquad {
            val w = 2 * PI * hz / sr
            val al = sin(w) / (2 * q)
            val c = cos(w)
            val amp = 10.0.pow(db / 40.0)
            return Biquad(1 + al * amp, -2 * c, 1 - al * amp, 1 + al / amp, -2 * c, 1 - al / amp)
        }
    }
}
