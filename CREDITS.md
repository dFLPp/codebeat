# Credits & licensing

CodeBeat has **two licences**, and they cover different things.

| What | Licence |
|---|---|
| Source code (everything outside `public/tracks/`) | [MIT](LICENSE) |
| Bundled music (`public/tracks/*.mp3`) | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) — **not** MIT |

If you fork this repo, the music comes with you **and so does its licence**. You
may redistribute it — that is exactly what CC BY permits — but you must keep the
attribution below, keep the licence link, and not imply Kevin MacLeod endorses
you. You may not relicense the audio under MIT, and neither did we.

---

## Music — Kevin MacLeod, CC BY 4.0

All 33 bundled tracks are by **Kevin MacLeod** ([incompetech.com](https://incompetech.com/)),
licensed under [Creative Commons: By Attribution 4.0](https://creativecommons.org/licenses/by/4.0/).

The required attribution, in Kevin MacLeod's own published format, is:

> "&lt;Title&gt;" Kevin MacLeod (incompetech.com)
> Licensed under Creative Commons: By Attribution 4.0 License
> http://creativecommons.org/licenses/by/4.0/

This attribution ships **inside the app** (Home → *credits*, or Settings →
*Credits*), not only in this file — CC BY requires the credit to travel with the
work, and a README does not travel with a deployed web page.

### Were the files changed?

**One of the 33 was.** CC BY 4.0 requires this to be stated, so:

| Track | Change |
|---|---|
| "EDM Detection Mode" | Trimmed to the first 105 seconds of the original, 3-second fade-out, re-encoded to 128 kbps MP3. |

**The other 32 are unmodified originals**, byte-for-byte as distributed by
incompetech — `scripts/fetch-tracks.mjs` streams the remote file straight to
disk and never transcodes, so anything it fetches is verbatim by construction.
Per-file sources are listed in [`public/tracks/LICENSE.md`](public/tracks/LICENSE.md).

CodeBeat also *analyses* every track — decode, beat-track, measure the groove —
and derives a **beatmap** (a list of note timestamps, in `src/data/tracks/*.json`).
A beatmap describes the music's rhythm; it is not a copy of the recording and not
a modification of it, and the audio is played back exactly as licensed.

### The tracks

✎ marks the one modified file.

- **"8bit Dungeon Boss"** — 134 BPM, 172s
- **"Angevin B"** — 120 BPM, 129s
- **"Bit Quest"** — 200 BPM, 192s
- **"Carefree"** — 96 BPM, 205s
- **"Cheery Monday"** — 102 BPM, 80s
- **"Cipher"** — 150 BPM, 231s
- **"Cut and Run"** — 107 BPM, 215s
- **"Digital Lemonade"** — 120 BPM, 180s
- **"Disco con Tutti"** — 115 BPM, 236s
- **"EDM Detection Mode"** — 128 BPM, 105s — ✎ trimmed, faded, re-encoded
- **"Electrodoodle"** — 120 BPM, 166s
- **"Exhilarate"** — 170 BPM, 145s
- **"Fluffing a Duck"** — 122 BPM, 67s
- **"Getting it Done"** — 135 BPM, 210s
- **"Gymnopédie No. 1"** — 77 BPM, 187s
- **"Latin Industries"** — 122 BPM, 201s
- **"Life of Riley"** — 102 BPM, 235s
- **"Maple Leaf Rag"** — 200 BPM, 179s
- **"Monkeys Spinning Monkeys"** — 144 BPM, 125s
- **"Ouroboros"** — 107 BPM, 162s
- **"Pamgaea"** — 188 BPM, 169s
- **"Pixel Peeker Polka (faster)"** — 73 BPM, 202s
- **"Robobozo"** — 95 BPM, 206s
- **"Salty Ditty"** — 60 BPM, 128s
- **"Scheming Weasel (faster)"** — 168 BPM, 89s
- **"Sneaky Snitch"** — 87 BPM, 137s
- **"Space Fighter Loop"** — 190 BPM, 101s
- **"Spazzmatica Polka"** — 140 BPM, 96s
- **"The Entertainer"** — 184 BPM, 193s
- **"Video Dungeon Crawl"** — 90 BPM, 213s
- **"Voltaic"** — 120 BPM, 196s
- **"Wallpaper"** — 186 BPM, 220s
- **"Werq"** — 125 BPM, 162s

Each is credited individually, by title, on the in-app Credits screen.

---

## Your own music

Music you add through the library is **yours and stays yours**. It is read in the
browser, decoded in a Web Worker, and cached in IndexedDB on your own device. It
is never uploaded, never sent to a server, and is not part of this repository —
so nothing you add here is redistributed by it.

That also means: adding a copyrighted track to *your* library is between you and
that copyright. CodeBeat does not host, share, or transmit it.

---

## Third-party code

All MIT-licensed, and each keeps its own copyright notice in the built bundle:

- [React](https://react.dev/) — Meta Platforms, Inc.
- [Monaco Editor](https://microsoft.github.io/monaco-editor/) — Microsoft Corporation
- [Vite](https://vite.dev/) — Evan You & Vite contributors
- [idb](https://github.com/jakearchibald/idb) — Jake Archibald

Audio analysis (onset detection, tempo estimation, groove measurement), chart
generation, and the scoring model are original work, MIT-licensed with the rest
of the source.
