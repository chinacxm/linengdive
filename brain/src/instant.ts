import type { DesktopAction } from './types.ts';

const SAFE_APP_NAME_RE = /^[\p{L}\p{N} ._-]{1,48}$/u;

const HOTKEY_MAP: Array<{
  pattern: RegExp;
  macKeys: string[];
  winLinKeys: string[];
  intent: string;
}> = [
  {
    pattern: /^(next\s+tab|switch\s+to\s+next\s+tab|下一个标签页?|切到下一标签页?)$/i,
    macKeys: ['ctrl', 'tab'],
    winLinKeys: ['ctrl', 'tab'],
    intent: 'Instant: Switch to next tab',
  },
  {
    pattern: /^(prev(?:ious)?\s+tab|上一个标签页?|切到上一标签页?)$/i,
    macKeys: ['ctrl', 'shift', 'tab'],
    winLinKeys: ['ctrl', 'shift', 'tab'],
    intent: 'Instant: Switch to previous tab',
  },
  {
    pattern: /^(new\s+tab|open\s+new\s+tab|新建标签页?)$/i,
    macKeys: ['cmd', 't'],
    winLinKeys: ['ctrl', 't'],
    intent: 'Instant: Open new tab',
  },
  {
    pattern: /^(go\s+back|navigate\s+back|back|后退|返回上一页)$/i,
    macKeys: ['cmd', '['],
    winLinKeys: ['alt', 'left'],
    intent: 'Instant: Navigate back',
  },
  {
    pattern: /^(go\s+forward|navigate\s+forward|forward|前进|下一页)$/i,
    macKeys: ['cmd', ']'],
    winLinKeys: ['alt', 'right'],
    intent: 'Instant: Navigate forward',
  },
  {
    pattern: /^(refresh|reload|reload\s+page|刷新|刷新页面)$/i,
    macKeys: ['cmd', 'r'],
    winLinKeys: ['ctrl', 'r'],
    intent: 'Instant: Reload active view',
  },
];

/**
 * Open-Skydive-inspired <1ms Zero-LLM Instant Command Fast-Path.
 * Matches common unambiguous desktop intents (scroll, tab/history navigation, open app)
 * deterministically with 0 tokens and 0 network latency while still passing through SafetyGuard.
 */
export function matchInstantCommand(
  goal: string,
  platform: NodeJS.Platform = process.platform,
): DesktopAction | null {
  const g = goal.trim();
  if (!g || g.length > 80) return null;

  // 1. Scroll commands
  if (/^(scroll\s+down|page\s+down|向下滚动|往下滚|往下翻|向下翻页)$/i.test(g)) {
    return {
      type: 'scroll',
      tier: 'L1_AX_SEMANTIC',
      deltaY: -240,
      deltaX: 0,
      intent: 'Instant: Scroll down',
      confidence: 1.0,
    };
  }
  if (/^(scroll\s+up|page\s+up|向上滚动|往上滚|往上翻|向上翻页)$/i.test(g)) {
    return {
      type: 'scroll',
      tier: 'L1_AX_SEMANTIC',
      deltaY: 240,
      deltaX: 0,
      intent: 'Instant: Scroll up',
      confidence: 1.0,
    };
  }
  if (/^(scroll\s+left|向左滚动|往左滚)$/i.test(g)) {
    return {
      type: 'scroll',
      tier: 'L1_AX_SEMANTIC',
      deltaY: 0,
      deltaX: -200,
      intent: 'Instant: Scroll left',
      confidence: 1.0,
    };
  }
  if (/^(scroll\s+right|向右滚动|往右滚)$/i.test(g)) {
    return {
      type: 'scroll',
      tier: 'L1_AX_SEMANTIC',
      deltaY: 0,
      deltaX: 200,
      intent: 'Instant: Scroll right',
      confidence: 1.0,
    };
  }

  // 2. Navigation hotkeys
  for (const hk of HOTKEY_MAP) {
    if (hk.pattern.test(g)) {
      return {
        type: 'hotkey',
        tier: 'L1_AX_SEMANTIC',
        keys: platform === 'darwin' ? hk.macKeys : hk.winLinKeys,
        intent: hk.intent,
        confidence: 1.0,
      };
    }
  }

  // 3. Direct app launch ("open Safari", "launch Calculator", "打开 日历", "启动 备忘录")
  // Excludes multi-step intents containing "and", "then", "并", "然后", URLs, or flags.
  const openMatch = g.match(/^(?:open|launch|打开|启动)\s+(.+)$/i);
  if (openMatch) {
    const targetApp = openMatch[1].trim();
    const isCompound = /\b(and|then|to|in|on|with)\b|(并且|然后|接着|并|再去|搜索|输入|点击)/i.test(targetApp);
    const looksLikePathOrUrl = /[/:\\;|&`$<>]/.test(targetApp) || targetApp.startsWith('-');
    if (!isCompound && !looksLikePathOrUrl && SAFE_APP_NAME_RE.test(targetApp)) {
      return {
        type: 'open_app',
        tier: 'L1_AX_SEMANTIC',
        appName: targetApp,
        targetLabel: targetApp,
        intent: `Instant: Open application "${targetApp}"`,
        confidence: 1.0,
      };
    }
  }

  return null;
}
