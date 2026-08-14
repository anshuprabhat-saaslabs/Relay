<div align="center">

![Relay — type at the speed of thought, in any app](docs/hero.png)

**Push-to-talk dictation for macOS. Words appear while you're still talking.**

**[Download for macOS](https://relayflowai.netlify.app/)** · MIT licensed · no API key, no email, no card
· runs on [PyAI Hear](https://docs.pyai.com/guides/streaming-stt)

</div>

---

Hold a hotkey anywhere on your Mac, say what you mean, and clean text lands in whatever
app you're in. Partials stream in at **185–205 ms** (in-region), the transcript is
restructured for the app you're typing into, and the final text is pasted before you've
finished the thought.

This is a free, open-source alternative to Wispr Flow (~$15/mo).

## See it work

<div align="center">

<video src="https://raw.githubusercontent.com/anshuprabhat-saaslabs/Relay/main/docs/demo.mp4" controls muted playsinline width="820"></video>

<sub>▶︎ <a href="https://raw.githubusercontent.com/anshuprabhat-saaslabs/Relay/main/docs/demo.mp4">Watch the demo</a> — dictating straight into a real app.</sub>

</div>

## Install

Two ways in. Neither needs an API key.

### 1. Download the app — no terminal required

Grab the latest build from **[relayflowai.netlify.app](https://relayflowai.netlify.app/)**
and follow the instructions there.

The build is unsigned, so macOS will object the first time. The disk image ships an
**`Install Relay.command`** — double-click it and it handles everything: installs to
`/Applications`, clears the quarantine flag, and launches. If you drag the app across by
hand instead, clear the flag yourself:

```bash
xattr -dr com.apple.quarantine /Applications/Relay.app
```

### 2. Run from source — five-minute setup

```bash
git clone https://github.com/anshuprabhat-saaslabs/Relay.git
cd Relay
npm install
npm start
```

Either way: **no key to paste.** On first launch Relay mints its own PyAI sandbox key via
`POST /auth/signup` and stores it encrypted in the macOS keychain-backed store. Grant
**Microphone** and **Accessibility** when asked, press <kbd>⌘</kbd><kbd>⇧</kbd><kbd>Space</kbd>,
and talk.

Building your own disk image: `npm run dist` produces `dist/Relay.dmg`.

## What it does

| | |
|---|---|
| **Live partials** | Words appear as you speak, not after you stop. |
| **App-aware output** | Slack gets a casual message, Mail gets an email, a terminal gets terse commands. Driven by the frontmost app. |
| **Learns your vocabulary** | Correct a misheard name once; it's remembered and fed to the cleanup model so it comes out right every time after. |
| **Paste, not clipboard** | Text is typed into the focused field. Falls back to the clipboard if Accessibility is off. |
| **Local by default** | History and vocabulary never leave the Mac. Audio is streamed only while you're actively dictating. |

<div align="center">
<img src="docs/onboarding.png" width="520" alt="Relay onboarding — the welcome screen">
</div>

## Correcting what it hears

Open **Recent dictations** (<kbd>⌘</kbd><kbd>Y</kbd>, the menu-bar icon, or Settings →
Privacy), hit **Fix text**, and edit. Relay diffs your edit against what it produced and
offers the substitutions as vocabulary entries:

```
Remember this correction for next time?
  ☑  bharat coyal  →  Bharat Goyal
```

Confirmed corrections are passed to the cleanup model as known spellings, so later takes
come out right even when the recogniser mangles the name a different way.

## Try it without talking

Sample data ships in the repo, so the demo needs zero setup:

- [`samples/demo-script.txt`](samples/demo-script.txt) — a script to read aloud that
  exercises filler-word removal, app-aware tone and vocabulary
- [`samples/glossary.json`](samples/glossary.json) — a seed vocabulary, loaded on first run

## The loop

Dictation runs through a named harness rather than a bare API call — the interesting part
is what happens when things go wrong.

| Part | What it does here |
|---|---|
| **Named loop** | `DictationUtterance`. Every run ends with a reason: shipped, partial, failed, deadline. |
| **Blocking gates** | Accessibility gate degrades to clipboard instead of silently dropping text. Empty transcripts never reach the paste queue. |
| **Bounded retry** | Sandbox key exhaustion re-mints and reconnects, capped by `maxSilentRemints`; the reason is attached to each attempt. |
| **Failure invariant** | Every run appends to `runs.jsonl`; quota events to `quota-events.jsonl`. No silent hangs. |
| **Capability registry** | Models and budgets live in [`electron/capabilities.json`](electron/capabilities.json), not in code. |
| **Safe parallelism** | Audio frames stream concurrently; pastes are serialised through a single queue. |
| **Budget governor** | `maxUtteranceMs`, `firstPartialWarnMs`, `maxReconnects` bound every session. |

## Configuration

Everything is optional — copy [`.env.example`](.env.example) to `.env` only if you want to
override something.

| Variable | Purpose |
|---|---|
| `RELAY_HOTKEY` | Override the dictation hotkey |
| `GROQ_API_KEY` | Enables LLM cleanup. Without it, Relay uses local rule-based cleanup. |
| `PYAI_API_KEY` | Skip sandbox signup and use your own key |

**Never commit a key.** `.env` is gitignored; there are no keys in this source tree.

## Requirements

macOS 11+, Node 18+. Apple Silicon and Intel.

Builds here are unsigned — installing on another Mac needs
`xattr -dr com.apple.quarantine /Applications/Relay.app`, or use the bundled
`Install Relay.command`, which does it for you.

## License

MIT — see [LICENSE](LICENSE).

<div align="center"><sub>Built at the SaaS Labs PyAI Hackathon · Runs on PyAI</sub></div>
