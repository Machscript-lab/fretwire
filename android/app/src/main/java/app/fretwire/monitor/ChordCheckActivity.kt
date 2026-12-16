package app.fretwire.monitor

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.Process
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import kotlin.math.max
import kotlin.math.pow

/**
 * Strum a power chord, get a plain-language list of what might stop Yousician
 * (or any chord detector) from recognising it.
 */
class ChordCheckActivity : Activity() {

    private val handler = Handler(Looper.getMainLooper())
    private lateinit var am: AudioManager

    private lateinit var inputLine: TextView
    private lateinit var meter: MeterView
    private lateinit var prompt: TextView
    private lateinit var heard: TextView
    private lateinit var checksBox: LinearLayout
    private lateinit var targetSpinner: Spinner

    @Volatile private var running = false
    @Volatile private var target: Int? = null
    private var thread: Thread? = null
    @Volatile private var detector: StrumDetector? = null
    private var strumCount = 0

    // Common order for guitarists: E first.
    private val targets = listOf(4, 5, 6, 7, 8, 9, 10, 11, 0, 1, 2, 3)

    private val tick = object : Runnable {
        override fun run() {
            val d = detector
            if (d != null) {
                meter.level = 10.0.pow(d.levelDb / 20).toFloat()
                meter.invalidate()
                if (d.listening) prompt.text = "Listening… keep holding the chord"
            }
            handler.postDelayed(this, 50)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        am = getSystemService(AudioManager::class.java)
        setContentView(buildUi())
    }

    override fun onResume() {
        super.onResume()
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startListening()
        } else {
            requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), 1)
        }
        handler.post(tick)
    }

    override fun onPause() {
        handler.removeCallbacks(tick)
        stopListening()
        super.onPause()
    }

    override fun onRequestPermissionsResult(code: Int, perms: Array<out String>, results: IntArray) {
        super.onRequestPermissionsResult(code, perms, results)
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) {
            startListening()
        } else {
            prompt.text = "Chord Check needs the audio permission to hear your guitar."
            checksBox.removeAllViews()
            checksBox.addView(Button(this).apply {
                text = "Open settings"
                setOnClickListener {
                    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")))
                }
            })
        }
    }

    // ---- Audio ----

    private fun startListening() {
        if (running) return
        Monitor.init(this)
        val usb = Monitor.usbInput(am)
        inputLine.text = if (usb != null) "Listening to: ${AudioEngine.describe(usb)}"
        else "No iRig found. Plug it in to test what Yousician hears (using the phone mic for now)."
        inputLine.setTextColor(if (usb != null) 0xFFB0B0C0.toInt() else 0xFFFFC04D.toInt())
        running = true
        thread = Thread({ loop(usb) }, "chord-check").also { it.start() }
    }

    private fun stopListening() {
        running = false
        thread?.join(1000)
        thread = null
        detector = null
    }

    @SuppressLint("MissingPermission")
    private fun loop(usb: android.media.AudioDeviceInfo?) {
        Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
        val sr = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
        val format = AudioFormat.Builder()
            .setEncoding(AudioFormat.ENCODING_PCM_FLOAT)
            .setSampleRate(sr)
            .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
            .build()
        val minBuf = AudioRecord.getMinBufferSize(sr, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_FLOAT)
        var rec: AudioRecord? = null
        for (src in listOf(MediaRecorder.AudioSource.UNPROCESSED, MediaRecorder.AudioSource.MIC)) {
            try {
                val r = AudioRecord.Builder().setAudioSource(src).setAudioFormat(format)
                    .setBufferSizeInBytes(max(minBuf, 4096 * 4)).build()
                if (r.state == AudioRecord.STATE_INITIALIZED) { rec = r; break }
                r.release()
            } catch (_: Exception) {}
        }
        if (rec == null) {
            handler.post { prompt.text = "Couldn't open the audio input. Close other apps using it and try again." }
            return
        }
        if (usb != null) rec.preferredDevice = usb
        val d = StrumDetector(sr) { strum ->
            val report = ChordAnalyzer.analyze(strum, target)
            handler.post { show(report) }
        }
        detector = d
        try {
            rec.startRecording()
            val buf = FloatArray(1024)
            while (running) {
                val n = rec.read(buf, 0, buf.size, AudioRecord.READ_BLOCKING)
                if (n < 0) break
                if (n > 0) d.feed(buf, n)
            }
        } catch (_: Exception) {
        } finally {
            try { rec.stop() } catch (_: Exception) {}
            rec.release()
        }
    }

    // ---- Results ----

    private fun show(r: ChordAnalyzer.Report) {
        strumCount++
        val main = r.mainProblem
        prompt.text = when {
            main == null -> "✓ That chord looks clean (strum $strumCount)"
            main.status == ChordAnalyzer.Status.FAIL -> "Most likely problem: ${main.title}"
            else -> "Worth fixing: ${main.title}"
        }
        prompt.setTextColor(
            when (main?.status) {
                null -> 0xFF3DF2B0.toInt()
                ChordAnalyzer.Status.FAIL -> 0xFFFF5C7A.toInt()
                else -> 0xFFFFC04D.toInt()
            }
        )
        heard.text = buildString {
            if (r.chordName != null) {
                append("Heard: ${r.chordName}")
                r.rootLabel?.let { append("\nRoot: $it") }
                append("\nFifth: ${r.fifthLabel ?: "not ringing"}")
                if (r.strays.isNotEmpty()) append("\nExtra: ${r.strays.joinToString(", ")}")
            } else {
                append("Heard: no clear chord")
            }
        }
        heard.visibility = View.VISIBLE

        checksBox.removeAllViews()
        for (c in r.checks) checksBox.addView(checkRow(c))
        if (main == null) {
            checksBox.addView(TextView(this).apply {
                text = "Your chord itself sounds right. If Yousician still misses it:\n" +
                        "• Run Yousician's latency calibration, so it judges your timing correctly.\n" +
                        "• In Yousician's settings, make sure it's using the iRig as its input.\n" +
                        "• Strum right on the beat and hold the chord until the next one.\n" +
                        "• Try once with Fretwire Monitor stopped, to rule it out."
                setTextColor(0xFFB0B0C0.toInt())
                textSize = 14f
                setLineSpacing(0f, 1.2f)
                setPadding(0, dp(14), 0, 0)
            })
        }
    }

    private fun checkRow(c: ChordAnalyzer.Check): View {
        val (icon, color) = when (c.status) {
            ChordAnalyzer.Status.FAIL -> "✕" to 0xFFFF5C7A.toInt()
            ChordAnalyzer.Status.WARN -> "!" to 0xFFFFC04D.toInt()
            ChordAnalyzer.Status.OK -> "✓" to 0xFF3DF2B0.toInt()
        }
        val row = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(10), 0, dp(10))
        }
        row.addView(TextView(this).apply {
            text = icon
            setTextColor(color)
            textSize = 18f
            typeface = Typeface.DEFAULT_BOLD
            gravity = Gravity.CENTER_HORIZONTAL
        }, LinearLayout.LayoutParams(dp(28), LinearLayout.LayoutParams.WRAP_CONTENT))
        val text = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        text.addView(TextView(this).apply {
            this.text = c.title
            setTextColor(Color.WHITE)
            textSize = 15f
            typeface = Typeface.DEFAULT_BOLD
        })
        if (c.status != ChordAnalyzer.Status.OK || c.detail.isNotBlank()) {
            text.addView(TextView(this).apply {
                this.text = c.detail
                setTextColor(if (c.status == ChordAnalyzer.Status.OK) 0xFF8A8A99.toInt() else 0xFFC8C8D4.toInt())
                textSize = 14f
                setLineSpacing(0f, 1.15f)
                setPadding(0, dp(2), 0, 0)
            })
        }
        row.addView(text, LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f))
        return row
    }

    // ---- UI ----

    private fun buildUi(): View {
        val col = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(28), dp(20), dp(28))
        }
        col.addView(TextView(this).apply {
            text = "CHORD CHECK"
            setTextColor(0xFF3DF2B0.toInt())
            textSize = 24f
            typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
            letterSpacing = 0.08f
        })
        col.addView(TextView(this).apply {
            text = "Find out why Yousician isn't hearing your power chords. Strum one, let it ring, and see what's off."
            setTextColor(0xFFB0B0C0.toInt())
            textSize = 14f
            setPadding(0, dp(4), 0, dp(16))
        })

        col.addView(TextView(this).apply {
            text = "Chord Yousician is asking for"
            setTextColor(0xFFB0B0C0.toInt())
            textSize = 13f
        })
        targetSpinner = Spinner(this)
        val labels = listOf("Any power chord") + targets.map { ChordAnalyzer.NOTE_NAMES[it] + "5" }
        targetSpinner.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_item, labels).also {
            it.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item)
        }
        targetSpinner.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) {
                target = if (pos == 0) null else targets[pos - 1]
            }
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }
        col.addView(targetSpinner)

        inputLine = TextView(this).apply {
            textSize = 13f
            setPadding(0, dp(12), 0, dp(8))
        }
        col.addView(inputLine)

        meter = MeterView(this)
        col.addView(meter, LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, dp(14)))

        prompt = TextView(this).apply {
            text = "Strum your power chord once and let it ring."
            setTextColor(Color.WHITE)
            textSize = 19f
            typeface = Typeface.DEFAULT_BOLD
            setPadding(0, dp(18), 0, dp(8))
        }
        col.addView(prompt)

        heard = TextView(this).apply {
            setTextColor(0xFFE0E0EA.toInt())
            textSize = 14f
            typeface = Typeface.MONOSPACE
            setLineSpacing(0f, 1.2f)
            setPadding(dp(14), dp(12), dp(14), dp(12))
            background = GradientDrawable().apply {
                cornerRadius = dp(12).toFloat()
                setColor(0xFF12121C.toInt())
            }
            visibility = View.GONE
        }
        col.addView(heard, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT
        ).apply { bottomMargin = dp(8) })

        checksBox = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        col.addView(checksBox)

        col.addView(TextView(this).apply {
            text = "Tip: pick the chord Yousician is asking for above, so I can tell you if you're on the wrong fret. " +
                    "Test with the same setup you use for Yousician (iRig, same gain)."
            setTextColor(0xFF70707F.toInt())
            textSize = 12f
            setPadding(0, dp(20), 0, 0)
        })

        return ScrollView(this).apply {
            setBackgroundColor(0xFF05050A.toInt())
            addView(col)
        }
    }
}
