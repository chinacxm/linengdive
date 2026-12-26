import { EventEmitter } from 'node:events';
import {
  ANDROID_DEFAULT_BLACKLIST,
  AndroidADBAdapter,
  parseAdbDevices,
  parseUIAutomatorXml,
  type AndroidDeviceInfo,
} from './adapters/android-adapter.ts';
import { LinuxNativeAdapter } from './adapters/linux-adapter.ts';
import { WindowsNativeAdapter } from './adapters/windows-adapter.ts';
import { UnixIPCClient } from './ipc-client.ts';
import type { LinengDiveConfig, NativeAdapter } from './types.ts';

export interface PlatformDaemonAdapter extends NativeAdapter {
  on(event: string, listener: (...args: any[]) => void): this;
  close(): void;
  startAudio?(): Promise<void>;
  stopAudio?(): Promise<void>;
  playAudio24k?(pcm24kBase64: string): Promise<void>;
  interruptAudio?(): Promise<void>;
}

/**
 * Selects the best native desktop adapter for the current operating system:
 * - macOS (`darwin`): Swift 6 LinengDiveApp via Unix Domain Socket IPC
 * - Windows (`win32`): WindowsNativeAdapter (PowerShell + .NET UI Automation + Win32 User32)
 * - Linux (`linux`): LinuxNativeAdapter (X11/Wayland xdotool/ydotool + AT-SPI2 + grim/scrot + zenity)
 */
export function createPlatformAdapter(
  config: LinengDiveConfig,
  platform: NodeJS.Platform = process.platform,
): PlatformDaemonAdapter {
  if (platform === 'darwin') {
    return new UnixIPCClient(config.socketPath);
  }
  if (platform === 'win32') {
    return new WindowsNativeAdapter(config) as unknown as PlatformDaemonAdapter;
  }
  if (platform === 'linux') {
    return new LinuxNativeAdapter(config) as unknown as PlatformDaemonAdapter;
  }
  // Fallback adapter for other POSIX platforms
  return new LinuxNativeAdapter(config) as unknown as PlatformDaemonAdapter;
}

export function getPlatformDisplayName(platform: NodeJS.Platform = process.platform): string {
  if (platform === 'darwin') return 'macOS (Swift 6 Native)';
  if (platform === 'win32') return 'Windows (UI Automation + Win32)';
  if (platform === 'linux') return 'Linux (X11/Wayland + AT-SPI2)';
  return `POSIX (${platform})`;
}

export {
  ANDROID_DEFAULT_BLACKLIST,
  AndroidADBAdapter,
  EventEmitter,
  LinuxNativeAdapter,
  WindowsNativeAdapter,
  parseAdbDevices,
  parseUIAutomatorXml,
  type AndroidDeviceInfo,
};
