# Local Voice Sidecar Setup & Probe Guide (`src/voice/providers.js`)

Quasnooze keeps its core runtime **zero-dependency** and **local-first**.  
On Windows, built-in `System.Speech` works out of the box (muted on launch, explicit consent, Signal Ribbon HUD, single-utterance `"Hey Quasnooze, <command>"`, custom wake phrase, `Ctrl+Alt+D` direct dictation, and pinned countdown timers).

When you want neural speech recognition, expressive neural TTS, or stronger **Indian-language voice support (`en-IN`, `hi`, `hi-Latn`, `ta`, `ta-Latn`, `te`, `kn`, `ml` — issue `#366`)**, attach any optional **loopback-only** sidecar below.

> **Privacy & safety guarantee:** Every adapter in `src/voice/providers.js` sets `cloudEgress: false` and enforces `assertLoopbackHostEndpoint()` (`127.0.0.1`, `localhost`, or `[::1]` only). Non-loopback hosts, URL credentials, and silent cloud fallbacks are refused.
>
> **Status honesty:** Overall voice maturity is **`ENGINEERING_PREVIEW`**. Adapter contracts and probes are unit-tested; **physical Windows microphone acceptance remains `not run / withheld`.**

---

## Built-in vs. Optional Local Providers

| Kind | Provider ID | Default Loopback Endpoint | Languages | Notes |
|---|---|---|---|---|
| Wake | `system-speech-wake` | *(in-process)* | `en-IN`, `en-US`, `en` | Built-in Windows host, one-shot & custom wake |
| Wake | `openwakeword` | `http://127.0.0.1:43121` | `en`, `en-IN`, `en-US` | Optional neural keyword spotter |
| Wake | `sherpa-onnx-wake` | `http://127.0.0.1:43122` | `en`, `en-IN`, `hi`, `ta`, `te`, `kn`, `ml` | Optional multilingual ONNX KWS |
| STT | `system-speech-stt` | *(in-process)* | `en-IN`, `en-US`, `en` | Built-in Windows dictation |
| STT | `whisper-cpp` | `http://127.0.0.1:8080` | All 10 supported tags | Recommended CPU/GPU Whisper server |
| STT | `faster-whisper` | `http://127.0.0.1:8000` | All 10 supported tags | OpenAI-compatible local server |
| STT | `sherpa-onnx-stt` | `http://127.0.0.1:43123` | All 10 supported tags | Streaming local ASR incl. Indic packs |
| TTS | `system-speech-tts` | *(in-process)* | `en-IN`, `en-US`, `en` | Built-in Windows synthesizer |
| TTS | `piper` | `http://127.0.0.1:5000` | `en`, `en-IN`, `en-US`, `hi`, `ta`, `te`, `ml` | Lightweight neural TTS (sentence streaming) |
| TTS | `kokoro` | `http://127.0.0.1:8880` | `en`, `en-US`, `en-IN`, `hi` | Expressive neural TTS (sentence streaming) |

---

## 1. `whisper.cpp` (local STT — loopback `127.0.0.1:8080`)

Build `whisper-server` from `ggerganov/whisper.cpp`, download a model (e.g. `ggml-small.bin` for multilingual EN/HI/TA/TE/KN/ML), and bind **strictly to loopback**:

```bash
./whisper-server \
  --host 127.0.0.1 \
  --port 8080 \
  --model models/ggml-small.bin \
  --language auto
```

Configure Quasnooze:

```bash
WHISPER_URL=http://127.0.0.1:8080/inference
```

## 2. `faster-whisper` (OpenAI-compatible STT — loopback `127.0.0.1:8000`)

Bind your local `faster-whisper-server` strictly to `127.0.0.1:8000` (never `0.0.0.0` on untrusted networks):

```bash
uvx faster-whisper-server --host 127.0.0.1 --port 8000
```

## 3. `Piper` (local neural TTS — loopback `127.0.0.1:5000`)

Download a local `.onnx` voice model (for example English `en_US-lessac-medium`, Hindi `hi_IN-*`, or Tamil/Telugu/Malayalam community Piper models) and serve on loopback:

```bash
python -m piper.http_server \
  --host 127.0.0.1 \
  --port 5000 \
  --model voices/en_US-lessac-medium.onnx
```

## 4. `sherpa-onnx` (multilingual streaming ASR / KWS — loopback `127.0.0.1:43123`)

Use an offline/streaming ONNX model pack bound to `127.0.0.1:43122` (wake) or `127.0.0.1:43123` (ASR). Quasnooze checks `/health` over loopback and fails closed to `available: false` if unreachable — never falling back to a cloud API.

---

## Probe Any Local Sidecar

Run this zero-dependency Node one-liner to verify reachability without enabling the microphone:

```bash
node --input-type=module -e '
import { probeVoiceProvider } from "./src/voice/providers.js";
console.log(await probeVoiceProvider({ id: "whisper-cpp", endpoint: "http://127.0.0.1:8080", fetchImpl: fetch }));
console.log(await probeVoiceProvider({ id: "piper", endpoint: "http://127.0.0.1:5000", fetchImpl: fetch }));
console.log(await probeVoiceProvider({ id: "sherpa-onnx-stt", endpoint: "http://127.0.0.1:43123", fetchImpl: fetch }));
'
```

Or inspect the server's read-only endpoint:

```bash
curl -s http://127.0.0.1:7777/api/voice/providers | node -e "console.log(JSON.stringify(JSON.parse(require('fs').readFileSync(0,'utf8')), null, 2))"
```

---

## Hardware Verification Checklist (Before Claiming Production Ready)

- [ ] Clean install on a non-dev Windows 10/11 PC using the packaged installer (`SHA256SUMS.txt` verified)
- [ ] Quiet-room & noisy-room spoken trials (`npm run desktop:voice-hardware`, `npm run speech:hardware`)
- [ ] 1-hour ambient false-wake watch
- [ ] Bluetooth headset disconnect/reconnect & sleep/resume recovery
- [ ] 8-hour idle RAM/CPU footprint check with Signal Ribbon hidden (`0%` animation timer)
- [ ] Indian English, Tamil, and Hindi spoken test set (`#366`)
