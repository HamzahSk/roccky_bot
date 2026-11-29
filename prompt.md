Diagnose Audio Sticker Playback Bug

The audio sticker plugin now successfully creates and sends stickers, but the audio cannot be played in WhatsApp.

Investigate the root cause before changing anything.

1. Inspect the current audio sticker implementation, recent changes, tests, and "DOCS_BAILEYS.md".
2. Compare the generated sticker structure with the actual WhatsApp/Baileys audio sticker format. Pay special attention to Ogg/Opus encoding, WebP packaging, MIME types, metadata, protobuf fields, and media upload.
3. Identify whether the problem comes from audio conversion, file packaging, message construction, or WhatsApp compatibility.
4. Add diagnostic tests or inspect generated files to verify that the embedded audio is valid and playable.
5. Check relevant implementations in "reference/" if needed.

Important:

- Do not rewrite the plugin blindly.
- Do not change unrelated plugins or core modules.
- Do not claim the issue is fixed without verifying the actual audio output.
- First report the confirmed root cause and proposed fix. Then implement the smallest reliable correction and run regression tests.

Keep the changes compatible with the existing ROCCKY BOT architecture, Node.js 22, and Bun.