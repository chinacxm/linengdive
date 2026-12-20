import test from 'node:test';
import assert from 'node:assert/strict';
import { GeminiLiveSession, type WebSocketLike } from '../src/live-session.ts';
import { DEFAULT_CONFIG } from '../src/config.ts';

class FakeSocket implements WebSocketLike {
  readyState = 1;
  sent: string[] = [];
  listeners = new Map<string, Array<(ev: unknown) => void>>();

  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
    this.emit('close', {});
  }
  addEventListener(type: string, listener: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(listener);
    this.listeners.set(type, arr);
  }
  emit(type: string, ev: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
}

test('GeminiLiveSession enforces 1 FPS + frame diff gating, resumption handle, and async tool responses', async () => {
  const socket = new FakeSocket();
  const toolCalls: string[] = [];
  let interrupted = false;

  const session = new GeminiLiveSession(
    { ...DEFAULT_CONFIG, geminiApiKey: 'test-key' },
    {
      onInterrupted: () => { interrupted = true; },
      onToolCall: async (call) => {
        toolCalls.push(call.name);
        return { status: 'completed', summary: 'Highlighted Dark Mode' };
      },
    },
    { createSocket: () => socket },
  );

  session.connect();
  socket.emit('open', {});
  assert.equal(socket.sent.length, 1);
  assert.match(socket.sent[0], /contextWindowCompression/);

  // Video frame gating: first sends, same hash skipped, too-soon skipped, changed after 1s sends
  assert.equal(session.sendVideoFrame('frame1', 'hash_a', 1000), true);
  assert.equal(session.sendVideoFrame('frame1', 'hash_a', 2500), false);
  assert.equal(session.sendVideoFrame('frame2', 'hash_b', 1500), false);
  assert.equal(session.sendVideoFrame('frame2', 'hash_b', 2200), true);

  // Resumption handle + interruption + async tool call
  await session.handleServerMessage(JSON.stringify({
    sessionResumptionUpdate: { newHandle: 'handle_xyz' },
    serverContent: { interrupted: true },
    toolCall: {
      functionCalls: [
        { id: 'tc_1', name: 'desktop_annotate_guide', args: { target: 'Dark Mode', label: 'Click here' } },
      ],
    },
  }));

  assert.equal(session.getResumptionHandle(), 'handle_xyz');
  assert.equal(interrupted, true);
  assert.deepEqual(toolCalls, ['desktop_annotate_guide']);
  assert.match(socket.sent[socket.sent.length - 1], /toolResponse/);
  session.close();
});
