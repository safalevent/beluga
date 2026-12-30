# TinyASR in Beluga

What writes down speech on the computer and on the phone when Claude can't, or shouldn't: [TinyASR](https://github.com/dkaraush/tinyasr),
in English, Turkish and Italian. The two `.wasm` files are built from its source by `build.mjs` (the commit is pinned there) and
kept in git, so nobody needs Rust to build Beluga. macOS and Linux build the same bytes, and CI checks that.

- `src/shared/tinyasr-engine.ts` has the rules: which language it is, the second try, what it couldn't write down.
- `src/core/tinyasr-worker.ts` runs it on the computer, on a thread of its own. `src/core/voice.ts` gets the models and deletes recordings.
- The phone app runs the same files in a page that nobody sees (`packages/companion/lib/tinyasr`). After a change here or of the
  rules, run `npm run tinyasr:bundle` there: CI checks it.
- The models' revision, sizes and hashes are in `src/shared/voice-models.ts` (`TINYASR_FILES`).
- `node scripts/check-voice.mjs` writes down the recordings in `check/`, with the real models. CI runs it with the
  app's own bundle on macOS, Windows and Linux.

## How it compares

Measured on 2026-12-30 on an Apple M4 Pro, against what it replaced: Whisper Turbo (q8) through whisper.cpp. Both had the
same clips and were told the language. The read clips are FLEURS (people reading). The coding prompts are 24 sentences
in each language about programming, spoken by macOS voices.

| Words wrong | Clips | TinyASR | Whisper Turbo |
| --- | --- | --- | --- |
| Turkish, read | 329 | 7.4% | 6.3% |
| Turkish, coding prompts | 24 | 8.2% | 2.4% |
| Italian, read | 120 | 5.1% | 2.7% |
| Italian, coding prompts | 24 | 5.6% | 4.1% |
| English, read | 60 | 11.2% | 8.2% |
| English, coding prompts | 24 | 14.6% | 7.5% |

| 112 s of Turkish | TinyASR (processor) | Whisper Turbo (processor) |
| --- | --- | --- |
| Time | 4.8 s | 43 s |
| Processor time | 4.7 s | 292 s |
| Memory | 206 MB | 1230 MB |

On the M4 Pro's graphics card, Whisper Turbo took 7.6 s for each 112 s of the Turkish read clips. The download is 98 MB, where Whisper's was 834 MB.

What came out of it:

- **All at once, not live.** TinyASR can take a whole recording or listen live. The error rates are the same (Turkish
  7.2% and 7.8% on 60 read clips), and live needs about ten times the processor time.
- **A second try.** On 48 more English prompts the first way found no words in 2, and lost part of others. When there
  are fewer words than the speech can hold, the live way tries too, and the one with more words is kept. That left no
  recording empty, and took those prompts from 18.8% to 16.6%.
- **`en-ru-uk` for English.** On 200 more read clips it had 10.1% wrong and `en-es-it-pt` 11.6%; on the 48 prompts, 18.8% and 27.5%.
  Italian is only in the second, so both come.
- **Which language.** With "Any", tinylid picks among the three. From 3 s of speech on it was right in all 417 clips (English,
  Turkish and Italian), at 2 s in 417 of 420, and at 1 s in 400 of 420. So under 2 s, the language of the words before counts more.
- **Another language.** At 3 s it refuses 271 of 282 clips in Spanish, Portuguese, German and French, and 3 of the 417
  in its own languages. German gets through most often (6 of 62). Someone who picks a language in Settings is never refused.
