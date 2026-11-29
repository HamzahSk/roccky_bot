Plugin Audit, Recovery & Feature Integration

Read "AGENTS.md" and "DOCS_BAILEYS.md" first. Then inspect the entire plugin system and explore all relevant files inside "reference/".

1. Audit Existing Plugins

Review every existing plugin in the project.

Identify plugins that:

- No longer work or frequently produce errors.
- Depend on expired APIs, outdated endpoints, or websites that are down.
- Have broken scraping, extraction, or downloading logic.
- Have incomplete features or poor error handling.
- Duplicate functionality that could be improved or consolidated.

Do not assume a plugin is broken just because its source website is temporarily unavailable. Investigate and verify the actual cause.

2. Explore Reference Plugins

Explore the entire "reference/" folder, including plugins and their supporting utilities.

Find useful features that are not yet available in ROCCKY BOT or could improve existing plugins.

Important:

- Extract features and functionality, not entire bot implementations.
- Adapt the useful logic to ROCCKY BOT's existing architecture.
- Do not blindly copy dependencies, utilities, configuration systems, or command handlers from other bots.
- Preserve ROCCKY BOT's naming conventions, plugin structure, and existing utilities.
- Avoid adding duplicate features.

3. Fix & Integrate

Based on the audit:

- Repair outdated or broken existing plugins.
- Replace unavailable APIs or website sources with reliable alternatives when possible.
- Improve scraping, extraction, URL detection, and media downloading.
- Integrate useful new features discovered in "reference/".
- Add new plugins when a feature is genuinely missing.
- Improve validation, error handling, response formatting, and user experience.
- Keep plugins lightweight and compatible with Node.js 22 and Bun.

Prioritize reliable implementations over simply increasing the number of plugins.

4. Compatibility & Safety

- Follow the existing ROCCKY BOT plugin architecture.
- Reuse existing utilities whenever possible.
- Avoid unnecessary dependencies.
- Preserve existing commands and behavior unless a change is necessary.
- Do not expose API keys, credentials, or sensitive configuration.
- Do not modify unrelated core modules.
- Ensure each plugin handles unavailable services gracefully.

5. Testing

After making changes:

- Check all modified plugins for syntax and import errors.
- Verify plugin loader compatibility.
- Test available APIs, website extraction, and download workflows.
- Validate downloaded files before sending them.
- Test Baileys message handling and media delivery where applicable.
- Run existing project tests.

Do not claim a feature works without actual verification. Clearly distinguish tested features from implementations that could not be tested because an external service is unavailable.

6. Execution Strategy

Work systematically:

1. Map the existing plugin architecture.
2. Audit existing plugins.
3. Explore and categorize reference features.
4. Identify the best improvements and additions.
5. Implement them incrementally.
6. Test every changed plugin.
7. Review for duplicate logic and unnecessary changes.

Do not stop after producing an audit report. Proceed with implementing the improvements.

Final Report

Provide:

- Existing plugins repaired.
- New plugins or features integrated.
- Reference files used as inspiration.
- APIs or sources replaced and why.
- Dependencies added or removed.
- Testing results.
- Remaining limitations.

Focus on delivering a more reliable and feature-rich ROCCKY BOT without unnecessary architectural changes.