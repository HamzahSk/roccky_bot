Fix Audio Sticker & TikTok Downloader

Read "AGENTS.md", "DOCS_BAILEYS.md", and inspect the existing plugins before making changes. Also explore the "reference/" folder for relevant working implementations.

1. Audio Sticker Plugin

- Recheck and fix the entire implementation.
- Use the reference implementations as guidance.
- Ensure audio is converted and sent using the correct WhatsApp audio sticker message format.
- Verify MIME types, metadata, encoding, and Baileys compatibility.
- Do not confuse audio stickers with ordinary audio or voice notes.
- Handle invalid files, conversion errors, and temporary-file cleanup.

2. TikTok Downloader Plugin

- Review and fix the existing implementation.
- Use relevant references from "reference/".
- Ensure URL detection, extraction, and downloading work correctly.
- Support videos and image slideshows if possible.
- Validate downloaded content to prevent sending HTML pages or invalid media.
- Preserve media quality and handle expired links or extraction failures.

3. Project Requirements

- Follow "AGENTS.md" and the existing ROCCKY BOT plugin architecture.
- Reuse existing utilities and avoid duplicate implementations.
- Maintain Node.js 22 and Bun compatibility.
- Avoid unnecessary dependencies.
- Do not modify unrelated plugins or core modules.

4. Verification

Test both plugins, check imports and syntax, verify Baileys compatibility, and ensure the plugin loader can load them.

Do not claim successful functionality without actual verification. If a feature is unsupported, explain the limitation instead of creating a fake implementation.

Focus only on these two plugins. Keep the implementation clean, reliable, and consistent with ROCCKY BOT.