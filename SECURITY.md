# Security Policy

## Supported Versions

| Version | Supported |
| :--- | :---: |
| `0.7.x` | ✅ |
| `0.6.x` | ✅ |
| `< 0.6.0` | ❌ |

## Security Architecture & Data Boundaries

**linengdive** is designed around strict **fail-closed** local security boundaries:

1. **Process & IPC Isolation**
   - macOS binds `/tmp/linengdive.sock` with `0700` owner-only permissions and acquires a POSIX `flock` single-writer lock (`/tmp/linengdive-<uid>.lock`) to prevent concurrent agents from competing over desktop input.
   - Local Admin Console (`127.0.0.1:38420`) enforces strict `Host` and `Origin` allowlists, per-session random `X-Linengdive-Token` CSRF headers on all mutating `POST`/`DELETE` endpoints, strict Content-Security-Policy (`default-src 'self'`), and HTML output escaping (`esc()`).
2. **Four-Stage Input & Semantic Safety Gate**
   - `PreToolUse` hook + deterministic `SafetyGuard` intercept destructive, send/publish, payment, and credential intents and pause for a native physical `Confirm` dialog (rejecting synthetic events and external MCP auto-approval).
   - Optional secondary zero-pixel `SafetyDecider` (`off | ollama | provider`) can only escalate `allow -> ask/deny` and can never downgrade a deterministic `SafetyGuard` block.
   - `ObservationEnvelope` checks the active `bundleId` immediately before input synthesis and aborts (`stale_envelope_app_changed`) if window focus changed mid-plan.
   - `300ms Calm` pointer guard aborts clicks on physical pointer drift (`>= 3px`), and emergency stops invoke `releaseHeldInputs()`.
3. **Privacy & Credential Hygiene**
   - Password managers (`1Password`, `Keychain Access`, `Bitwarden`, `KeePassXC`, `Seahorse`) and linengdive's own HUD/overlay are excluded from capture.
   - Password fields (`AXSecureTextField` / `IsPassword` / `password text`) are never read or mutated in `act` or `background` mode.
   - Linux offline Whisper HTTP transcription strictly requires a literal loopback URL (`127.0.0.1`, `::1`, or `localhost`) with `redirect: 'error'`, and deletes temporary WAV buffers immediately.
   - API keys are stored in isolated per-provider OS vault slots (**macOS Keychain**, **Windows DPAPI**, **Linux Secret Service**), never plaintext `config.json`.
   - `AppNotesStore` rejects credential patterns (`sk-`, `AIza`, `ghp_`, `Bearer`, private key headers, password assignments) with HTTP `400`.

## Code Signing & Release Verification Policy

- Pre-built macOS `.dmg`, Windows `.zip`, and Linux `.tar.gz` bundles are currently community-built (ad-hoc signed on macOS; Authenticode-unsigned on Windows) and published exclusively on [GitHub Releases](https://github.com/chinacxm/linengdive/releases) alongside `SHA256SUMS`.
- The official `scripts/install.sh` and `scripts/install.ps1` installers always verify the downloaded artifact's SHA-256 hash against the release `SHA256SUMS` before extracting or clearing macOS quarantine attributes.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately via **GitHub Security Advisories** (`Security` tab -> `Report a vulnerability`) at:
https://github.com/chinacxm/linengdive/security/advisories/new

Include reproduction steps, affected OS/version, and impact. We aim to acknowledge reports within 48 hours and publish a fix promptly.
