ROCCKY BOT — Architecture Cleanup, Project Refactoring & AGENTS.md

The current ROCCKY BOT codebase has become increasingly messy due to inconsistent AI-generated modifications. Its directory structure, module organization, naming conventions, and plugin architecture need a proper cleanup.

Your task is to perform a comprehensive project audit, simplify and reorganize the architecture, standardize the plugin system, and create a detailed "AGENTS.md" file to guide future AI agents.

IMPORTANT: This is a maintenance and architecture-refactoring task. Do not focus on adding new features. Prioritize code quality, simplicity, consistency, and maintainability.

1. Inspect the Entire Project First

Before making any changes:

- Read "README.md" and all important project documentation.
- Read "DOCS_BAILEYS.md" to understand the WhatsApp integration.
- Inspect the complete directory structure.
- Understand the entry point, configuration, plugin loader, event handlers, utilities, database, and core systems.
- Trace how modules depend on and interact with each other.
- Identify duplicated code, unused modules, obsolete implementations, unnecessary dependencies, and confusing directory structures.
- Inspect existing plugins and understand their execution flow.

Do not start moving or deleting files before understanding their actual usage and dependencies.

2. Simplify and Reorganize the Project Structure

Restructure the project into a clean, logical, and easy-to-navigate architecture.

Follow these principles:

- Group files by functionality and responsibility.
- Keep closely related code together.
- Avoid excessive directories and nested subdirectories.
- Do not split everything into separate files without a practical reason.
- Combine small, tightly related modules when it improves readability.
- Avoid unnecessary abstractions, wrappers, and architectural layers.
- Use clear, descriptive, and consistent file and directory names.
- Every directory should have a clear purpose.
- Remove redundant organizational layers.

Review "src/" and "lib/"

Pay special attention to these directories.

- Determine whether both directories are actually necessary.
- Eliminate duplicated responsibilities between them.
- Remove unused, obsolete, broken, or unreachable implementations.
- Move actively used code into more appropriate locations.
- Remove directories that no longer serve a meaningful purpose.
- Do not preserve existing directory structures just for backward compatibility if they only add complexity.

You are free to redesign the directory structure when necessary, provided that all active functionality remains intact.

The goal is a compact, understandable architecture, not a complicated enterprise-style structure.

3. Standardize the Plugin Architecture

Plugins are a core part of ROCCKY BOT. Their structure and conventions must be consistent.

Audit and improve:

- Plugin directory organization.
- Plugin naming conventions.
- Command definitions and aliases.
- Plugin metadata.
- Handler and execution flow.
- Permissions and owner-only restrictions.
- Message context and quoted-message handling.
- Error handling.
- Shared utility usage.
- Plugin loading and registration.

Establish one consistent plugin format based on the existing ROCCKY BOT architecture.

Requirements:

- Plugins should be straightforward to create and maintain.
- Avoid unnecessary boilerplate.
- Avoid duplicating common functionality across plugins.
- Use shared utilities for genuinely reusable operations.
- Keep plugin-specific logic inside its respective plugin.
- Do not introduce unnecessary plugin abstractions or complex registration systems.
- Ensure existing plugins continue to work after refactoring.

Do not blindly adopt plugin structures from other bot projects. ROCCKY BOT must retain its own architectural conventions.

4. Remove Dead Code and Unnecessary Dependencies

Perform a careful cleanup across the entire repository.

Remove:

- Unused source files.
- Unreferenced modules.
- Duplicate implementations.
- Abandoned experimental code.
- Obsolete compatibility layers.
- Unnecessary helper functions.
- Unused dependencies.
- Empty directories.
- Configuration files that are no longer relevant.

Before removing anything, verify that it is not dynamically imported, referenced by the plugin loader, required at runtime, or used by scripts and workflows.

Update "package.json" and the lockfile whenever dependencies change.

Do not remove functionality simply because it is not immediately obvious how it is used.

5. Preserve Existing Functionality

This is a refactoring task, not a feature-removal task.

Preserve all working functionality, including:

- WhatsApp connection and authentication.
- Baileys event handling.
- Message processing.
- Plugin execution.
- Downloader system.
- Tools and utilities.
- Chatbot and AI integration.
- Database operations.
- Owner-only features.
- Existing commands and aliases.
- Media processing.
- Logging and error handling.

Fix broken implementations when they are clearly related to the refactoring, but avoid unrelated feature changes.

Do not replace working implementations with simplified placeholders.

6. Create a Comprehensive AGENTS.md

After understanding the project architecture, create a root-level "AGENTS.md".

This file will serve as the primary instruction manual for future AI coding agents working on ROCCKY BOT.

It must contain practical, project-specific rules covering:

Project Overview

- What ROCCKY BOT is.
- Its runtime and technology stack.
- Main entry points.
- High-level architecture.

Directory Structure

- Explain the purpose of every important directory.
- Identify where new features, plugins, utilities, and configurations belong.
- Include a concise directory tree.

Coding Conventions

- JavaScript ESM conventions.
- Naming conventions.
- Import and export conventions.
- Error-handling standards.
- Logging conventions.
- Code organization principles.

Plugin Development Rules

- The exact plugin structure and format.
- How plugins are discovered and loaded.
- How commands and aliases are registered.
- How permissions are handled.
- How shared utilities should be used.
- How to add a new plugin without modifying unrelated modules.

Architecture Protection Rules

Future AI agents MUST:

1. Inspect existing implementations before creating new ones.
2. Reuse existing utilities instead of duplicating functionality.
3. Never create new directories without a clear architectural reason.
4. Never split simple code into unnecessary modules.
5. Never rename or move files without updating all references.
6. Never delete existing functionality without verifying its usage.
7. Never introduce dependencies without a valid reason.
8. Never rewrite entire modules when a targeted modification is sufficient.
9. Never create alternative implementations of existing systems without justification.
10. Keep documentation synchronized with architectural changes.

Development and Testing

- How to install dependencies.
- How to run the bot.
- How to run tests and validation.
- How to check plugin compatibility.
- Supported Node.js and Bun versions.

AGENTS.md must describe the actual resulting implementation, not an imagined architecture.

Keep the instructions concise enough to be practical but detailed enough to prevent future architectural mistakes.

7. Documentation Updates

After restructuring:

- Update "README.md" to reflect the actual project structure.
- Update setup and development instructions if necessary.
- Document important architectural decisions.
- Remove outdated documentation.
- Ensure all documented commands and paths are valid.
- Keep "DOCS_BAILEYS.md" as the Baileys technical reference unless it genuinely needs corrections.

Avoid maintaining contradictory documentation.

8. Validation and Testing

After completing the refactoring:

1. Check all import paths and module references.
2. Verify that the application entry point still works.
3. Verify plugin discovery and loading.
4. Run syntax checks.
5. Run available tests and linting.
6. Check dependency consistency.
7. Verify Node.js 22 and Bun compatibility.
8. Search for references to deleted or renamed files.
9. Inspect the final Git diff for accidental deletions or unrelated modifications.

Do not claim something works unless it has actually been verified.

9. Final Report

Provide a concise but informative report containing:

- Previous architectural problems identified.
- New directory structure.
- Files and directories moved, merged, renamed, or removed.
- Plugin architecture improvements.
- Dependencies removed or changed.
- Main changes made to "AGENTS.md".
- Tests and validation results.
- Known issues or unfinished work.

Final Instructions

Work incrementally and carefully.

Do not perform a blind mass rewrite.

Do not introduce unnecessary complexity.

Do not sacrifice existing functionality for a cleaner-looking structure.

Prioritize simplicity, consistency, readability, and maintainability.

The final result should make ROCCKY BOT easier for both human developers and AI agents to understand, navigate, and extend without repeatedly breaking unrelated parts of the project.