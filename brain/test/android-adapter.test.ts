import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  AndroidADBAdapter,
  DEFAULT_CONFIG,
  LinengDiveEngine,
  parseAdbDevices,
  parseUIAutomatorXml,
} from '../src/index.ts';

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'linengdive-adb-'));
}

const SAMPLE_DEVICES = `List of devices attached
emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 transport_id:1
192.168.1.20:5555      device model:Pixel_9 transport_id:2
ABCDEF1234             offline
`;

const SAMPLE_XML = `UI hierchary dumped to: /dev/tty
<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>
<hierarchy rotation="0">
  <node index="0" text="Battery" resource-id="com.android.settings:id/title" class="android.widget.TextView" clickable="true" enabled="true" focused="false" password="false" bounds="[40,200][300,280]" />
  <node index="1" text="SecretPass123!" resource-id="com.example:id/pw" class="android.widget.EditText" clickable="true" enabled="true" focused="true" password="true" bounds="[40,320][600,400]" />
</hierarchy>`;

test('parseAdbDevices parses USB, wireless, and offline entries', () => {
  const devices = parseAdbDevices(SAMPLE_DEVICES);
  assert.equal(devices.length, 3);
  assert.equal(devices[0].serial, 'emulator-5554');
  assert.equal(devices[0].state, 'device');
  assert.equal(devices[1].model, 'Pixel_9');
  assert.equal(devices[2].state, 'offline');
});

test('parseUIAutomatorXml converts bounds and masks password fields', () => {
  const nodes = parseUIAutomatorXml(SAMPLE_XML);
  assert.equal(nodes.length, 2);
  assert.equal(nodes[0].id, 'com.android.settings:id/title');
  assert.equal(nodes[0].title, 'Battery');
  assert.deepEqual(nodes[0].frame, { x: 40, y: 200, width: 260, height: 80 });

  assert.equal(nodes[1].role, 'AXSecureTextField');
  assert.equal(nodes[1].title, 'Password Field');
  assert.equal(nodes[1].value, undefined);
  assert.ok(!JSON.stringify(nodes).includes('SecretPass123!'));
});

test('AndroidADBAdapter enforces privacy blacklist, safe exec args, and fail-closed confirm', async () => {
  const calls: string[][] = [];
  let currentFocus = 'mCurrentFocus=Window{abc u0 com.android.settings/.Settings}';

  const adapter = new AndroidADBAdapter(
    {},
    {
      serial: 'emulator-5554',
      execAdb: async (args, opts) => {
        calls.push(args);
        if (args[0] === 'devices') return { stdout: SAMPLE_DEVICES, stderr: '' };
        if (args.includes('dumpsys')) return { stdout: currentFocus, stderr: '' };
        if (args.includes('size')) return { stdout: 'Physical size: 1080x2400', stderr: '' };
        if (args.includes('uiautomator')) return { stdout: SAMPLE_XML, stderr: '' };
        if (opts?.binary) return { stdout: '', stderr: '', buffer: Buffer.from('PNG_FAKE') };
        return { stdout: '', stderr: '' };
      },
    },
  );

  assert.equal(await adapter.ping(), true);
  assert.equal(await adapter.requestConfirm('delete', 'high risk'), false); // fail-closed

  const ctx = await adapter.getContext();
  assert.equal(ctx.bundleId, 'com.android.settings');
  assert.equal(ctx.nodeCount, 2);

  const frame = await adapter.captureFrame();
  assert.equal(frame.byteSize, 8);
  assert.ok(frame.frameHash.length > 0);

  // Switch to blacklisted password manager -> must block context & capture
  currentFocus = 'mCurrentFocus=Window{def u0 com.onepassword.android/.MainActivity}';
  const blCtx = await adapter.getContext();
  assert.equal(blCtx.windowTitle, '[PRIVACY_BLACKLISTED]');
  assert.equal(blCtx.nodeCount, 0);
  await assert.rejects(() => adapter.captureFrame(), /privacy blacklist/i);

  // Action validation
  assert.equal(await adapter.openApp('com.bad;rm -rf /'), false);
  assert.equal(await adapter.openApp('com.onepassword.android'), false);
  assert.equal(await adapter.openApp('com.android.settings'), true);
  await assert.rejects(() => adapter.typeText('你好中文'), /ASCII/i);
  await adapter.typeText('hello world');
  await adapter.pressHotkey(['home', 'back']);
  await adapter.scroll(-300);

  assert.ok(calls.some((c) => c.join(' ').includes('input text hello%sworld')));
  assert.ok(calls.some((c) => c.join(' ').includes('input keyevent KEYCODE_HOME')));
  assert.ok(calls.some((c) => c.join(' ').includes('input swipe 540 1200 540 900 220')));
});

test('AndroidADBAdapter works seamlessly with LinengDiveEngine snapshotRefs and actOnRef', async () => {
  const dir = makeTempDir();
  const tapped: string[][] = [];
  const adapter = new AndroidADBAdapter(
    {},
    {
      execAdb: async (args) => {
        if (args[0] === 'shell' && args[1] === 'dumpsys') {
          return { stdout: 'mCurrentFocus=Window{abc u0 com.android.settings/.Settings}', stderr: '' };
        }
        if (args.includes('size')) return { stdout: 'Physical size: 1080x2400', stderr: '' };
        if (args.includes('uiautomator')) return { stdout: SAMPLE_XML, stderr: '' };
        if (args[1] === 'input' && args[2] === 'tap') tapped.push(args);
        return { stdout: '', stderr: '' };
      },
    },
  );
  try {
    const engine = new LinengDiveEngine(
      { ...DEFAULT_CONFIG, dataDir: dir, provider: 'demo', privacyMode: 'ax_only' },
      adapter,
    );
    const snap = await engine.snapshotRefs();
    assert.equal(snap.ok, true);
    assert.equal(snap.refs[0].title, 'Battery');

    const res = await engine.actOnRef({
      ref: 1,
      action: 'click',
      mode: 'background',
      expectedBundleId: 'com.android.settings',
    });
    assert.equal(res.status, 'completed');
    assert.equal(tapped.length, 1);
    assert.deepEqual(tapped[0], ['shell', 'input', 'tap', '170', '240']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
