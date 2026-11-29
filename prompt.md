Fix Audio Sticker Plugin

Read "AGENTS.md" and "DOCS_BAILEYS.md" first. Then inspect the existing audio sticker plugin and all relevant implementations inside the "reference/" folder.

1. Investigate the Root Cause

The audio sticker feature is currently broken. Perform a complete investigation of the existing implementation.

- Trace the entire process from media detection, downloading, audio conversion, uploading, protobuf serialization, to WhatsApp message delivery.
- Use "reference/sticker-sa.js" as the primary working reference, especially its "deliverStickerAudio()" implementation.
- Inspect related utilities and the actual "proto" export from the reference.
- Compare the reference implementation with the installed Baileys version and the current project's message structure.
- Pay special attention to how the reference embeds "AudioMessage" into "StickerMessage" using protobuf encoding and "$unknowns".
- Investigate whether the current implementation's direct assignment of "audioMessage" to "stickerMessage" is actually supported and serialized by the installed protobuf schema.

2. Implement the Fix

- Fix the actual root cause, not just symptoms.
- Adapt the working reference mechanism to the current project's architecture and Baileys version.
- Ensure audio is properly converted to Opus/Ogg and uploaded using compatible APIs.
- Preserve sticker metadata, dimensions, animation information, audio MIME type, and duration.
- Ensure the final outgoing message uses the correct WhatsApp audio sticker format.
- Do not turn it into an ordinary audio message or voice note.
- Handle unsupported media, conversion failures, upload errors, and temporary-file cleanup properly.
- Reuse existing project utilities and avoid unnecessary dependencies.

Important: Do not blindly copy protobuf field numbers, "$unknowns", internal APIs, or upload methods from the reference. Verify their compatibility first. Do not invent unsupported message formats.

3. Verification

- Check syntax, imports, and plugin loader compatibility.
- Verify audio conversion and resulting media metadata.
- Verify the final protobuf serialization and outgoing message structure.
- Test actual WhatsApp delivery if a connected session is available.
- Do not claim successful delivery without a real test.

4. Scope

Only modify the audio sticker plugin and strictly necessary shared utilities. Do not touch the TikTok downloader, unrelated plugins, or other core functionality.

Final Report

Explain the root cause, the implemented fix, how the reference was adapted, Baileys compatibility, and actual verification results. Clearly state anything that could not be tested.