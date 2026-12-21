---
name: desktop-control
description: Control desktop apps, draw transparent screen coaching highlights, inspect macOS Accessibility trees, and replay recorded Skills via linengdive.
---

# linengdive Desktop Control Skill

Use this skill when the user wants to interact with a native desktop application, highlight an interface element visually, or replay a recorded desktop workflow.

## Available MCP Tools

- `desktop_get_context`: Fetch the active app name, bundle ID, window title, and compact `AXUIElement` tree.
- `desktop_execute_goal`: Execute a high-level desktop UI goal locally inside the Fast Brain (`L1 AX -> L2 Visual` fallback).
- `desktop_annotate_guide`: Draw a click-through highlight box and step badge on the user's screen without clicking.
- `desktop_list_skills`: List compiled Record-to-Skill desktop workflows.
- `desktop_replay_skill`: Replay a saved desktop workflow deterministically.
- `desktop_get_dashboard`: Open the interactive **linengdive Dashboard** MCP App (audit timeline, Skills, privacy blacklist, cost meter).

## Safety & Architecture Rules (v0.4.0)

1. Always prefer Antigravity shell/code tools (`L0_DIRECT`) when a task does not require GUI interaction.
2. High-risk goals involving delete, send, publish, pay, or credentials are gated by `hooks.json` (`force_ask` / `ask`) and require physical clicks on the native desktop `Confirm` card (synthetic clicks and external MCP calls cannot approve).
3. Every click enforces a `300ms Calm` pointer-drift guard (cancels if physical pointer drifts ≥ 3px) and an `ObservationEnvelope` active-app fence (aborts if frontmost `bundleId` changed while planning).
4. Moving the physical mouse or double-pressing `Escape` triggers an immediate local kill-switch inside the native daemon and automatically releases held keys/buttons.
5. Supports native **Anthropic Claude API** (`claude-haiku-4-5` / `claude-sonnet-4-6` / `claude-opus-4-6`), **Google Gemini API**, OpenAI-compatible APIs, and warm streaming subscription CLIs (`agy`, `claude`, `gemini`, `codex`).
