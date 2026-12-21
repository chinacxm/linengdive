import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SERVICE_NAME = 'com.linengdive.api-key';
const ACCOUNT_NAME = 'default';

function getWindowsDpapiPath(): string {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.linengdive');
  return path.join(base, 'linengdive', 'api-key.dpapi');
}

function hasLinuxSecretTool(): boolean {
  if (process.platform !== 'linux') return false;
  try {
    execFileSync('which', ['secret-tool'], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

export function getCredentialStoreName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'macOS Keychain';
  if (platform === 'win32') return 'Windows DPAPI (ProtectedData)';
  if (platform === 'linux') {
    return hasLinuxSecretTool() ? 'Linux Secret Service (libsecret)' : 'Local File (0600)';
  }
  return 'Local File (0600)';
}

/**
 * Cross-platform OS credential store helper (no shell interpolation):
 * - macOS: Login Keychain via /usr/bin/security
 * - Windows: DPAPI CurrentUser encryption via .NET ProtectedData
 * - Linux: libsecret / GNOME Keyring / KWallet via `secret-tool`
 */
export function isKeychainSupported(platform: NodeJS.Platform = process.platform): boolean {
  if (platform === 'darwin') return true;
  if (platform === 'win32') return true;
  if (platform === 'linux') return hasLinuxSecretTool();
  return false;
}

export function readApiKeyFromKeychain(): string | undefined {
  if (process.platform === 'darwin') {
    try {
      const out = execFileSync(
        '/usr/bin/security',
        ['find-generic-password', '-s', SERVICE_NAME, '-a', ACCOUNT_NAME, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 },
      ).trim();
      return out || undefined;
    } catch {
      return undefined;
    }
  }

  if (process.platform === 'win32') {
    const dpapiPath = getWindowsDpapiPath();
    if (!fs.existsSync(dpapiPath)) return undefined;
    try {
      const ps = `
Add-Type -AssemblyName System.Security
$enc = [Convert]::FromBase64String((Get-Content -Raw -Path $env:LD_DPAPI_PATH).Trim())
$dec = [System.Security.Cryptography.ProtectedData]::Unprotect($enc, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[System.Text.Encoding]::UTF8.GetString($dec)
`;
      const encoded = Buffer.from(ps, 'utf16le').toString('base64');
      const out = execFileSync(
        process.env.LINENGDIVE_POWERSHELL || 'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 5000,
          windowsHide: true,
          env: { ...process.env, LD_DPAPI_PATH: dpapiPath },
        },
      ).trim();
      return out || undefined;
    } catch {
      return undefined;
    }
  }

  if (process.platform === 'linux' && hasLinuxSecretTool()) {
    try {
      const out = execFileSync(
        'secret-tool',
        ['lookup', 'service', SERVICE_NAME, 'account', ACCOUNT_NAME],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 3000 },
      ).trim();
      return out || undefined;
    } catch {
      return undefined;
    }
  }

  return undefined;
}

export function writeApiKeyToKeychain(secret: string): boolean {
  const trimmed = secret.trim();
  if (!trimmed) return false;

  if (process.platform === 'darwin') {
    try {
      execFileSync(
        '/usr/bin/security',
        ['add-generic-password', '-U', '-s', SERVICE_NAME, '-a', ACCOUNT_NAME, '-w', trimmed],
        { stdio: ['ignore', 'ignore', 'ignore'], timeout: 3000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  if (process.platform === 'win32') {
    try {
      const dpapiPath = getWindowsDpapiPath();
      fs.mkdirSync(path.dirname(dpapiPath), { recursive: true });
      const ps = `
Add-Type -AssemblyName System.Security
$raw = [Convert]::FromBase64String($env:LD_SECRET_B64)
$enc = [System.Security.Cryptography.ProtectedData]::Protect($raw, $null, [System.Security.Cryptography.DataProtectionScope]::CurrentUser)
[System.IO.File]::WriteAllText($env:LD_DPAPI_PATH, [Convert]::ToBase64String($enc))
`;
      const encoded = Buffer.from(ps, 'utf16le').toString('base64');
      execFileSync(
        process.env.LINENGDIVE_POWERSHELL || 'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
        {
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 5000,
          windowsHide: true,
          env: {
            ...process.env,
            LD_DPAPI_PATH: dpapiPath,
            LD_SECRET_B64: Buffer.from(trimmed, 'utf8').toString('base64'),
          },
        },
      );
      return true;
    } catch {
      return false;
    }
  }

  if (process.platform === 'linux' && hasLinuxSecretTool()) {
    try {
      execFileSync(
        'secret-tool',
        ['store', '--label=linengdive API Key', 'service', SERVICE_NAME, 'account', ACCOUNT_NAME],
        { input: trimmed, stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export function deleteApiKeyFromKeychain(): boolean {
  if (process.platform === 'darwin') {
    try {
      execFileSync(
        '/usr/bin/security',
        ['delete-generic-password', '-s', SERVICE_NAME, '-a', ACCOUNT_NAME],
        { stdio: ['ignore', 'ignore', 'ignore'], timeout: 3000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  if (process.platform === 'win32') {
    try {
      const dpapiPath = getWindowsDpapiPath();
      if (fs.existsSync(dpapiPath)) fs.rmSync(dpapiPath, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  if (process.platform === 'linux' && hasLinuxSecretTool()) {
    try {
      execFileSync(
        'secret-tool',
        ['clear', 'service', SERVICE_NAME, 'account', ACCOUNT_NAME],
        { stdio: ['ignore', 'ignore', 'ignore'], timeout: 3000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  return false;
}
