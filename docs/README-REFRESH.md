# README refresh — research and design record

**Date:** 2026-12-30. **Scope:** `README.md` and the visual assets it presents. This is a documentation design record, not a product benchmark or a claim of a new live demo.

## Sources inspected

The repository also keeps a 2026-10-30 corpus in [market-snapshot.json](market-snapshot.json). I re-checked the live README headings and asset patterns through the GitHub API on the date above.

| Reference | Patterns worth borrowing |
|---|---|
| [Open WebUI](https://github.com/open-webui/open-webui) | A concise value proposition, a prominent installation path, a demo, and separate ecosystem/troubleshooting/support material. |
| [Khoj](https://github.com/khoj-ai/khoj) | Centered logo, a small functional badge row, Quick Start, “See it in action,” FAQ, and contributor acknowledgement. |
| [Jan](https://github.com/janhq/jan) | A wide banner, Installation, Features, Build from Source, System Requirements, Troubleshooting, and Acknowledgements. |
| [Dify](https://github.com/langgenius/dify) | Quick start before advanced setup, scannable feature groups, community/contributing channels, security disclosure, and theme-aware images. |
| [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm) | A feature list, self-hosting instructions, a dedicated telemetry/privacy section, and contributor acknowledgement. |
| [LibreChat](https://github.com/danny-avila/LibreChat) | Centered brand lockup, feature overview, resources, and contributor sections. |
| [Open Interpreter](https://github.com/openinterpreter/open-interpreter) | Installation first, then features, documentation, and license. |

## Section-by-section decisions

| README section | Research-informed change |
|---|---|
| Hero | Use a self-contained **Speech Bubble** repository lockup rather than substituting the organization's Q mark. Keep one sentence of positioning, four functional badges, and direct demo/docs links. Remove the badge wall and star CTA. |
| Quick start | Move the shortest install path before the long demo. Keep the no-model verification step, expected output, source fallback, and demo-mode warning visible. |
| See it in action | Follow the demo patterns in Open WebUI, Khoj, and AnythingLLM, but do not disguise synthetic material as a live recording. Use larger, clearly labelled scripted GIFs and provide static alternatives. |
| Explore the site | Keep the useful site map, but shorten each description so the page is easier to scan. |
| Why Quasnooze | Lead with the three evidence labels and the fault-injection result; keep the actual terminal example. |
| Features | Use a labelled two-column table with concrete example prompts, following the scannable feature lists in Open WebUI, Dify, and AnythingLLM. |
| How it works | Keep native Mermaid for theme-independent rendering and link the detailed SVG architecture diagram. |
| Privacy | Follow the dedicated privacy/telemetry patterns in AnythingLLM and LibreChat. State local defaults, plaintext/opt-in encryption, microphone boundaries, telemetry, and the fact that tools are not an OS sandbox. |
| Evidence | Use the repository's generated light/dark benchmark SVG cards, then retain the guarded table with sample sizes and reproduce commands. Add the `benchmarks` anchor used by the start-here guide. |
| Status and limitations | Keep engineering-preview, hardware, speech, and privilege limitations next to the claims they qualify. Link the competitive-frontier report instead of hiding known gaps. |
| Voice and microphone setup | Keep the synthetic/hardware distinction and the exact withholding rules; add the capture commands in a copyable block. |
| Documentation and FAQ | Gather documentation links in one place and answer the first-time visitor's model, demo, sandbox, and security-reporting questions. |
| Contributors, community, contributing, license | Preserve the generated contributors block and the repository's contribution/security/license destinations; follow Khoj, Dify, and LibreChat's acknowledgement/community patterns. |

## Asset and honesty checks

- `assets/quasnooze-logo.svg` and `.png` are the selected **Speech Bubble** repository lockup. The SVG wordmark is converted to vector paths, and `assets/quasnooze-speech-mark.svg` / `.png` provide the icon-only assistant mark. The Fluid Motion ribbons remain the voice-engine visualizer identity; the organization mark remains separate.
- `assets/banner.svg` is vector artwork; `assets/banner.png` is its static raster counterpart. The banner is 1200×500 with larger type and stronger contrast.
- `assets/quasnooze-showcase.gif` and `assets/demo.gif` remain byte-identical, silent, scripted five-state previews, kept for the demo URL and no longer embedded in the README. They are not live AI, audio, or tool recordings.
- `assets/verify-demo.gif` is rendered from real `quasnooze verify` output with scripted faults. `assets/verify-demo.png` is the same final frame for reduced-motion/fallback use.
- The README keeps the engineering-preview status, withheld physical-microphone numbers, synthetic-speech qualification, mock-model conversation qualification, and tools-are-not-a-sandbox warning.
- No full request → approval → Verified screen recording is claimed. [DEMO-SHOTLIST.md](DEMO-SHOTLIST.md) remains the recording plan.

## Reproduce / validate

```bash
python3 scripts/build-repo-logo.py      # selected logo; Python 3 + fontTools + resvg
python3 scripts/build-brand-assets.py   # Python 3 + Pillow; Fluid Motion asset build
python3 scripts/verify-gif.py           # real verifier output + static frame
npm run contributors:check
npm run site:data:check
npm run audit
npm run bench:check
node --test --test-concurrency=4
```

The Fluid Motion asset build also refreshes the shared site/social copies; it deliberately does not overwrite the selected repository lockup. Generated contributor content must only be changed through `npm run contributors`.
