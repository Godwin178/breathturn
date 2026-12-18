# BreathTurn 🌬️

Hands-free reading paced by your breath. Built for the **DEV Presage SmartSpectra SDK Challenge: Round Two** (Dec 9–27, 2026) — Accessibility / Wellbeing category.

Many people cannot easily tap, swipe, or hold a device for long — arthritis, tremor, low vision, recovering from injury, or simply hands full. BreathTurn uses the **Presage SmartSpectra SDK** (`@smartspectra/node-sdk`) to measure live breathing rate, chest movement, and pulse from an ordinary camera, then:

- **A deep inhale turns the page** (chest-breathing signal, debounced).
- **Slow breathing grows the text** larger and calmer; fast breathing returns it to normal size.
- Live breathing rate + pulse are shown in large type, with screen-reader announcements (`aria-live`).
- Keyboard arrows still work — breathing is an *additional* input, never the only one.

Wellness information only. Not a medical device; no diagnosis or treatment claims.

## Run it

Requirements: Node.js 20+, a webcam, a free SmartSpectra API key.

1. Get a free key: register at https://physiology.presagetech.com/auth/register (no credit card).
2. Install and run:

```bash
npm install
export SMARTSPECTRA_API_KEY=your-key-here   # never commit this
npm start                                    # http://localhost:8080
```

3. Open the page, tick the consent box, press **Start live camera**, face the camera with your chest visible, and breathe.

No camera handy? Measure from a recorded clip instead: `POST /start` with `{"consent":true,"mode":"file","filePath":"/path/to/clip.mp4"}` — the SDK's `useFile()` input runs the same measurement pipeline.

## How the SDK is used

`server.mjs` creates one `SmartSpectraSDK` session requesting `breathingMetrics` + `cardioMetrics`, telemetry **off**, then decodes each `metrics` packet with `decodeMetrics()` and streams breathing rate, pulse, and chest movement to the browser over Server-Sent Events. The browser never touches the camera or the API key; all measurement happens in the Node process on-device.

## Consent & data handling

- Camera starts only after an explicit consent tick + Start press; Stop ends the session immediately.
- Frames are measured in memory and discarded. Nothing is recorded, stored, shared, or retained — no database, no files, no analytics.
- The SDK connects to Presage only to authenticate the API key / validate the subscription; metric computation is on-device. Telemetry is disabled (`enableTelemetry: false`).
- The API key lives only in the `SMARTSPECTRA_API_KEY` environment variable — never in code or logs. In token-gated demo mode (`DEMO_MODE=1`) it may instead be pasted into the page's password field: it travels over HTTPS into the server process memory for that one session only, is never stored/logged/broadcast, the field clears on Start, and Stop/timeout clears it from memory.
- No optional AI services are used.

## License

MIT
