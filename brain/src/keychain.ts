import { execFileSync } from 'node:child_process';

const SERVICE_NAME = 'com.linengdive.api-key';
const ACCOUNT_NAME = 'default';

/**
 * macOS login Keychain helper using /usr/bin/security (no shell interpolation).
 * Keeps API keys out of plaintext ~/.gravity-dive/config.json.
 */
export function isKeychainSupported(): boolean {
  return process.platform === 'darwin';
}

export function readApiKeyFromKeychain(): string | undefined {
  if (!isKeychainSupported()) return undefined;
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

export function writeApiKeyToKeychain(secret: string): boolean {
  if (!isKeychainSupported() || !secret.trim()) return false;
  try {
    execFileSync(
      '/usr/bin/security',
      ['add-generic-password', '-U', '-s', SERVICE_NAME, '-a', ACCOUNT_NAME, '-w', secret.trim()],
      { stdio: ['ignore', 'ignore', 'ignore'], timeout: 3000 },
    );
    return true;
  } catch {
    return false;
  }
}

export function deleteApiKeyFromKeychain(): boolean {
  if (!isKeychainSupported()) return false;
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
