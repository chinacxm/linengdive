import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readProviderKeyFromVault, writeApiKeyToKeychain } from './keychain.ts';
import type { LinengDiveConfig } from './types.ts';

export const DEFAULT_CONFIG: LinengDiveConfig = {
  socketPath:
    process.env.LINENGDIVE_SOCKET ||
    (process.platform === 'win32' ? '\\\\.\\pipe\\linengdive' : '/tmp/linengdive.sock'),
  dataDir: process.env.LINENGDIVE_DATA_DIR || path.join(os.homedir(), '.linengdive'),
  adminPort: Number(process.env.LINENGDIVE_ADMIN_PORT || 38420),
  language: (process.env.LINENGDIVE_LANG === 'en' ? 'en' : 'zh'),
  provider:
    (process.env.LINENGDIVE_PROVIDER as LinengDiveConfig['provider']) ||
    (process.env.GEMINI_API_KEY
      ? 'gemini'
      : process.env.ANTHROPIC_API_KEY
        ? 'anthropic'
        : 'gemini_cli'),
  apiBaseUrl: process.env.LINENGDIVE_API_BASE_URL || '',
  geminiApiKey: process.env.GEMINI_API_KEY,
  anthropicApiKey: process.env.ANTHROPIC_API_KEY,
  openaiCompatApiKey: process.env.OPENAI_API_KEY,
  l1Model: 'gemini-3.5-flash-lite',
  l2Model: 'gemini-3.6-flash',
  liveModel: 'gemini-2.5-flash-native-audio-preview',
  liveProtocol: (process.env.LINENGDIVE_LIVE_PROTOCOL === 'openai_realtime' ? 'openai_realtime' : 'gemini_live'),
  virtualCursorEnabled: true,
  screenMemoryEnabled: process.env.LINENGDIVE_SCREEN_MEMORY === '1',
  offlinePrivateMode: process.env.LINENGDIVE_OFFLINE_PRIVATE === '1',
  dailyBudgetUsd: 1.0,
  privacyMode: 'hybrid',
  livePrivateApp: process.env.LINENGDIVE_LIVE_PRIVATE_APP || '',
  safetyDecider: (process.env.LINENGDIVE_DECIDER as LinengDiveConfig['safetyDecider']) || 'off',
  safetyDeciderBaseUrl: process.env.LINENGDIVE_DECIDER_URL || 'http://127.0.0.1:11434/v1',
  safetyDeciderModel: process.env.LINENGDIVE_DECIDER_MODEL || 'qwen2.5:3b',
  appNotesEnabled: true,
  appBlacklist: [
    'com.1password.1password',
    'com.apple.keychainaccess',
    'com.bitwarden.desktop',
    '1password.exe',
    'keepass.exe',
    'keepassxc.exe',
    'bitwarden.exe',
    '1password',
    'keepassxc',
    'bitwarden',
    'org.gnome.seahorse',
  ],
  highRiskConfirm: true,
  maxStepsPerGoal: 20,
  knownCanvasApps: [
    'com.figma.Desktop',
    'com.tencent.xinWeChat',
    'com.adobe.Photoshop',
    'com.blenderfoundation.blender',
    'figma.exe',
    'wechat.exe',
    'photoshop.exe',
    'blender.exe',
    'gimp',
    'blender',
  ],
};

export function loadConfig(overrides: Partial<LinengDiveConfig> = {}): LinengDiveConfig {
  const dataDir = overrides.dataDir ?? DEFAULT_CONFIG.dataDir;
  const configPath = path.join(dataDir, 'config.json');
  let fileConfig: Partial<LinengDiveConfig> = {};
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
      overrides.geminiApiKey !== undefined
        ? overrides.geminiApiKey
        : (process.env.GEMINI_API_KEY ??
          readProviderKeyFromVault('gemini') ??
          fileConfig.geminiApiKey),
    anthropicApiKey:
      overrides.anthropicApiKey !== undefined
        ? overrides.anthropicApiKey
        : (process.env.ANTHROPIC_API_KEY ??
          readProviderKeyFromVault('anthropic') ??
          fileConfig.anthropicApiKey),
    openaiCompatApiKey:
      overrides.openaiCompatApiKey !== undefined
        ? overrides.openaiCompatApiKey
        : (process.env.OPENAI_API_KEY ??
          readProviderKeyFromVault('openai_compat') ??
          fileConfig.openaiCompatApiKey),
  };
}

export function saveConfig(config: LinengDiveConfig): void {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const persisted = { ...config };

  // Persist each provider's API key into its own isolated OS vault slot (never overwrite another provider's key)
  if (persisted.geminiApiKey) {
    const stored = writeApiKeyToKeychain(persisted.geminiApiKey, 'gemini');
    if (stored || (process.env.GEMINI_API_KEY && persisted.geminiApiKey === process.env.GEMINI_API_KEY)) {
      delete persisted.geminiApiKey;
    }
  }
  if (persisted.anthropicApiKey) {
    const stored = writeApiKeyToKeychain(persisted.anthropicApiKey, 'anthropic');
    if (stored || (process.env.ANTHROPIC_API_KEY && persisted.anthropicApiKey === process.env.ANTHROPIC_API_KEY)) {
      delete persisted.anthropicApiKey;
    }
  }
  if (persisted.openaiCompatApiKey) {
    const stored = writeApiKeyToKeychain(persisted.openaiCompatApiKey, 'openai_compat');
    if (stored || (process.env.OPENAI_API_KEY && persisted.openaiCompatApiKey === process.env.OPENAI_API_KEY)) {
      delete persisted.openaiCompatApiKey;
    }
  }

  fs.writeFileSync(
    path.join(config.dataDir, 'config.json'),
    JSON.stringify(persisted, null, 2),
    { encoding: 'utf8', mode: 0o600 },
  );
}

/**
 * Returns true when Agent-S style one-click Offline Private Mode is active.
 * Enforces: ax_only (zero screenshots), no cloud Live voice, no ScreenMemory recording.
 */
export function isOfflinePrivateMode(config: Pick<LinengDiveConfig, 'offlinePrivateMode'>): boolean {
  return Boolean(config.offlinePrivateMode);
}

export function applyOfflinePrivatePreset(config: LinengDiveConfig): LinengDiveConfig {
  if (!config.offlinePrivateMode) return config;
  config.privacyMode = 'ax_only';
  config.screenMemoryEnabled = false;
  return config;
}
