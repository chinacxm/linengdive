---
name: desktop-control
description: Control desktop apps, draw transparent screen coaching highlights, inspect macOS Accessibility trees, and replay recorded Skills via GravityDive.
---

# GravityDive Desktop Control Skill

Use this skill when the user wants to interact with a native desktop application, highlight an interface element visually, or replay a recorded desktop workflow.

## Available MCP Tools

- `desktop_get_context`: Fetch the active app name, bundle ID, window title, and compact `AXUIElement` tree.
- `desktop_execute_goal`: Execute a high-level desktop UI goal locally inside the Fast Brain (`L1 AX -> L2 Visual` fallback).
- `desktop_annotate_guide`: Draw a click-through highlight box and step badge on the user's screen without clicking.
- `desktop_list_skills`: List compiled Record-to-Skill desktop workflows.
- `desktop_replay_skill`: Replay a saved desktop workflow deterministically.
- `desktop_get_dashboard`: Open the interactive **GravityDive Dashboard** MCP App (audit timeline, Skills, privacy blacklist, cost meter).

## Safety Rules

1. Always prefer Antigravity shell/code tools when a task does not require GUI interaction.
2. High-risk goals involving delete, send, publish, pay, or credentials are gated by `hooks.json` (`force_ask` / `ask`).
3. Moving the physical mouse or double-pressing `Escape` triggers an immediate local kill-switch inside the native daemon.
