# Sounds

Drum and vocal samples for the Studio (/studio). Each kit is a folder;
the site loads files by these exact names. The kit lanes that have a file are listed in
KIT_LANES in src/app/lib/studio.ts; add a lane there when you add its file (src/app/lib/kit.test.ts
fails if a listed file is missing).

```
public/sounds/
  jersey-club-loops/    loop stems for the Studio's Sounds browser: jcr-<kit>-<bpm>bpm-<stem>.wav
                        (listed in LOOPS in src/app/lib/studio.ts; 16-bit WAV, each a whole number of bars)
  jersey-club-midi/     drum patterns: jcr-<name>-<bpm>bpm-<drum>.mid, one file per drum
                        (listed in MIDI_PATTERNS in src/app/lib/studio.ts)
  LICENSE.txt           the terms for everything above
  jersey-kit-1/         one-shots for the beat editor's lanes (Skyway, by Borivers)
    kick.wav
    clap.wav
    snare.wav
    hat.wav
    openhat.wav
    squeak.wav        not added yet: the Squeak lane uses the built-in sound
    vox.wav           not added yet: the Vox lane is empty until you load a sound
    LICENSE.txt       where the sounds came from and what the licence allows
```

## File rules

- WAV, 44.1 kHz or 48 kHz, 16 or 24 bit. Mono is fine for drums.
- One hit per file, trimmed: the sound starts at 0 ms with no silence before it.
- Peaks around -1 dB, no clipping. No reverb tails longer than the hit needs.
- Lower-case names with hyphens, no spaces.

## Rights (required before anything is published)

Only add sounds you have the right to give away on a public website:
sounds you recorded or made yourself, or a kit whose licence allows redistribution
in a free tool. Most sample-pack licences allow using the sounds in your own music but
NOT re-distributing the raw files, and audio taken from someone else's video or record is
not yours to publish. Say where each sound came from in LICENSE.txt.
