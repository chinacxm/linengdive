# GravityDive Desktop Routing Rules

- **Prefer native tools first (L0)**: For file edits, shell commands, git, tests, and code search, always use Antigravity's built-in tools instead of clicking desktop UI.
- **Keep main context lean**: Delegate high-frequency desktop click loops to `desktop_execute_goal`. Never poll raw screenshots into the main conversation repeatedly.
- **Use Guidance mode when teaching**: When the user asks "where is X" or "how do I do X in this app", call `desktop_annotate_guide` to highlight the element on screen instead of taking over their mouse.
- **Respect privacy & safety**: Never bypass the `pre-tool-safety` hook or `appBlacklist`. Sensitive apps (1Password, Keychain, Bitwarden) are excluded at the OS `ScreenCaptureKit` level.
