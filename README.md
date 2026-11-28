# FRETWIRE

Turns guitar tab into an assisted play-along that listens to you through the microphone. It also has a tuner.

It is a static web app (a PWA) with no build step and no dependencies. GitHub Pages serves it from the repo root.

## Using it

1. **Tuner.** Pick a tuning and play one string. The big letters show the note you're playing. The highlighted string is the one you're probably tuning. Tap a string to hear its reference note.
2. **Add tab.** Paste either of these:
   - a **Songsterr link**, e.g. `https://www.songsterr.com/a/wsa/...-tab-s6187358`, then pick a part (guitar parts only; vocals and drums are hidden)
   - **plain-text ASCII tab** (`e|---0---3---|` …). The rhythm is guessed, so these open in WAIT mode.

   If Songsterr refuses to give its data to another website, the importer shows a link. Open it, select all, copy, and paste the result back into the box.
3. **Play.**
   - **WAIT**: the tab stops on each note or chord until it hears you play it. HINT plays the note for you.
   - **PLAY**: scrolls at tempo after a one-bar count-in. Each note is graded PERFECT, EARLY/LATE or MISS.
   - **LISTEN**: the app plays the part for you.
   - **SPEED** goes from 25% to 150%. **BARS** picks a section; you can also drag the tab to choose a start bar. **LOOP** repeats the section. **CLICK** turns on a metronome.

Songs are saved in the browser on that device (localStorage). The best score is recorded for full-song PLAY runs at 100% speed or faster.

## How the listening works (`src/detect.js`, `src/audio.js`, `src/player.js`)

- **Onsets (pick attacks)** are jumps in high-passed energy, checked in 256-sample hops across every new block of audio. This means a re-strum of a chord that is still ringing still registers.
- **Notes.** For each note it expects, it checks the first six harmonics in a 170 ms FFT window. A note counts only if:
  - the fundamental or 2nd harmonic is present,
  - at least 3 harmonics stand above the noise floor, and
  - it beats its semitone neighbours.
- **Chords** pass with all notes, or all but one for chords of three or more.
- **After an attack**, the same test runs on the spectral *difference* since the attack. Leftover ring from the previous chord can't make a wrong strum count.
- **Settings:**
  - *strictness* is the threshold multiple over the noise floor
  - *input delay compensation* is for PLAY-mode timing
  - *Virtual guitar* routes a synth into the detector instead of the mic, for trying the app without a guitar

## Tests

```sh
node test/detect.test.mjs        # note/chord/tuner detection on synthesized plucks (incl. phone-mic-like high-pass)
node test/tab.test.mjs [track.json]   # tab parsers; optionally pass a Songsterr track JSON
```

## Files

| file | what |
| --- | --- |
| `index.html`, `styles.css` | app shell + styles |
| `src/main.js` | screens: launcher, add tab, play, tuner, settings |
| `src/player.js` | WAIT / PLAY / LISTEN engine, scoring, virtual guitar |
| `src/highway.js` | canvas tab highway + fretboard hint |
| `src/detect.js` | FFT, YIN pitch, harmonic note matching |
| `src/audio.js` | mic input, onset detection |
| `src/tab.js` | Songsterr JSON + ASCII tab parsers → one timeline model |
| `src/songsterr.js` | Songsterr link import |
| `src/synth.js` | plucked-string synth + metronome click |
| `sw.js` | offline cache (bump `VERSION` when files change) |
