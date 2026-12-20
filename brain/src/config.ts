import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readApiKeyFromKeychain, writeApiKeyToKeychain } from './keychain.ts';
import type { GravityDiveConfig } from './types.ts';

export const DEFAULT_CONFIG: GravityDiveConfig = {
  socketPath: process.env.GRAVITY_DIVE_SOCKET || '/tmp/gravity-dive.sock',
  dataDir: process.env.GRAVITY_DIVE_DATA_DIR || path.join(os.homedir(), '.gravity-dive'),
  adminPort: Number(process.env.GRAVITY_DIVE_ADMIN_PORT || 38420),
  language: (process.env.LINENGDIVE_LANG === 'en' ? 'en' : 'zh'),
  provider:
    (process.env.GRAVITY_DIVE_PROVIDER as GravityDiveConfig['provider']) ||
    (process.env.GEMINI_API_KEY ? 'gemini' : 'gemini_cli'),
  apiBaseUrl: process.env.GRAVITY_DIVE_API_BASE_URL || '',
  geminiApiKey: process.env.GEMINI_API_KEY,
  l1Model: 'gemini-3.5-flash-lite',
  l2Model: 'gemini-3.6-flash',
  liveModel: 'gemini-2.5-flash-native-audio-preview',
  dailyBudgetUsd: 1.0,
  privacyMode: 'hybrid',
  appNotesEnabled: true,
  appBlacklist: [
    'com.1password.1password',
    'com.apple.keychainaccess',
    'com.bitwarden.desktop',
  ],
  highRiskConfirm: true,
  maxStepsPerGoal: 20,
  knownCanvasApps: [
    'com.figma.Desktop',
    'com.tencent.xinWeChat',
    'com.adobe.Photoshop',
    'com.blenderfoundation.blender',
  ],
};

export function loadConfig(overrides: Partial<GravityDiveConfig> = {}): GravityDiveConfig {
  const configPath = path.join(DEFAULT_CONFIG.dataDir, 'config.json');
  let fileConfig: Partial<GravityDiveConfig> = {};
  try {
    if (fs.existsSync(configPath)) {
      fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    }
  } catch {
    fileConfig = {};
  }
  return {
    ...DEFAULT_CONFIG,
    ...fileConfig,
    ...overrides,
    geminiApiKey:
      overrides.geminiApiKey ??
      process.env.GEMINI_API_KEY ??
      readApiKeyFromKeychain() ??
      fileConfig.geminiApiKey,
  };
}

export function saveConfig(config: GravityDiveConfig): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const persisted = { ...config };
  // Store API key in macOS Keychain instead of plaintext config.json whenever possible
  if (persisted.geminiApiKey) {
    const storedInKeychain = writeApiKeyToKeychain(persisted.geminiApiKey);
    if (storedInKeychain || (process.env.GEMINI_API_KEY && persisted.geminiApiKey === process.env.GEMINI_API_KEY)) {
      delete persisted.geminiApiKey;
    }
  }
  fs.writeFileSync(
    path.join(config.dataDir, 'config.json'),
    JSON.stringify(persisted, null, 2),
    { encoding: 'utf8', mode: 0o600 },
  );
}
