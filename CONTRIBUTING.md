# Contributing to linengdive

Thank you for contributing to **linengdive**! We welcome platform improvements, safety enhancements, provider adapters, UI refinements, and bug reports.

## Local Development Prerequisites

- **Node.js `>= 22.6.0`** (uses native `--experimental-strip-types`, zero runtime npm dependencies)
- **macOS 14+ (Apple Silicon)** with Command Line Tools (`Swift 6.0+`) if modifying `native/`
- **Windows 10/11** built-in PowerShell + .NET UI Automation if modifying `brain/src/adapters/windows-adapter.ts`
- **Linux (X11 / Wayland)** with `xdotool`/`ydotool`, `scrot`/`grim`, `zenity`, `python3-pyatspi` if modifying `brain/src/adapters/linux-adapter.ts`

## Verification Checklist Before Opening a PR

Run the full verification suite locally:

```bash
npm ci
npm run typecheck
npm test
npm run check:plugin
npm run doctor -- --json

# On macOS, also build and test the Swift 6 native layer:
npm run build:native:debug
npm run test:native
```

Every pull request automatically runs the **3-OS GitHub Actions CI matrix** (`ubuntu-latest`, `windows-latest`, and `macos-15`).

## Coding & Security Conventions

1. **Zero external runtime npm dependencies** in `brain/src/` and `plugin/` — keep devDependencies strictly for TypeScript checking (`typescript`, `@types/node`).
2. **Never weaken fail-closed safety**: `SafetyDecider` may only escalate `allow -> ask/deny`; `background` mode must never silently fall back to physical mouse movement; password fields must remain masked at the OS layer.
3. **Never interpolate untrusted strings into shell commands**: always pass arguments via `execFile`/`spawn` argv arrays, UTF-16LE `-EncodedCommand` + env vars on PowerShell, or stdin JSON on Python helpers.
4. **Keep bilingual UI (`zh` / `en`) and WCAG AA contrast (`>= 11px` functional text, strict CSP, `esc()` HTML escaping)** intact in `brain/src/admin-ui.html`, `brain/src/help-ui.html`, and `plugin/mcp-app/dashboard.html`.
5. Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`).
