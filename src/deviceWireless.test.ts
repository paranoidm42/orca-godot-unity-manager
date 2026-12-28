import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceWireless } from './deviceWireless.ts';
import type { WirelessCmdResult } from './deviceWireless.ts';

type Handler = (args: string[]) => WirelessCmdResult | Promise<WirelessCmdResult>;

function fake(handler: Handler) {
  const calls: string[][] = [];
  const delays: number[] = [];
  const wireless = createDeviceWireless({
    adb: async (args: string[]): Promise<WirelessCmdResult> => {
      calls.push([...args]);
      return handler(args);
    },
    delay: async (ms: number) => { delays.push(ms); },
  });
  return { wireless, calls, delays };
}

test('connect succeeds on connected text and returns serial', async () => {
  const { wireless, calls } = fake(() => ({ code: 0, stdout: 'connected to 192.168.1.20:5555\n', stderr: '' }));
  const result = await wireless.connect('192.168.1.20:5555');
  assert.equal(result.ok, true);
  assert.equal(result.serial, '192.168.1.20:5555');
  assert.deepEqual(calls, [['connect', '192.168.1.20:5555']]);
});

test('connect succeeds on already-connected text', async () => {
  const { wireless } = fake(() => ({ code: 0, stdout: 'already connected to 192.168.1.20:5555\n', stderr: '' }));
  assert.equal((await wireless.connect('192.168.1.20:5555')).ok, true);
});

test('connect treats exit-0 failure text as failure', async () => {
  const { wireless } = fake(() => ({ code: 0, stdout: 'cannot connect to 192.168.1.20:5555: Connection refused\n', stderr: '' }));
  const result = await wireless.connect('192.168.1.20:5555');
  assert.equal(result.ok, false);
  assert.match(result.message, /cannot connect/);
  assert.equal(result.serial, undefined);
});

test('connect rejects invalid addresses without calling adb', async () => {
  const { wireless, calls } = fake(() => ({ code: 0, stdout: 'connected to x:1', stderr: '' }));
  for (const address of ['', '-s', '192.168.1.20', '192.168.1.20:0', '192.168.1.20:65536', '192.168.1.20:abc', 'has space:5555', ':5555', 'a b:5555']) {
    const result = await wireless.connect(address);
    assert.equal(result.ok, false, address);
  }
  assert.equal(calls.length, 0);
});

test('pair succeeds and passes address and code', async () => {
  const { wireless, calls } = fake(() => ({ code: 0, stdout: 'Successfully paired to 192.168.1.20:37123\n', stderr: '' }));
  const result = await wireless.pair('192.168.1.20:37123', '123456');
  assert.equal(result.ok, true);
  assert.equal(result.serial, undefined);
  assert.deepEqual(calls, [['pair', '192.168.1.20:37123', '123456']]);
});

test('pair rejects bad code and bad address without calling adb', async () => {
  const { wireless, calls } = fake(() => ({ code: 0, stdout: 'Successfully paired', stderr: '' }));
  for (const code of ['', '12345', '1234567', 'abcdef', '12 456']) {
    assert.equal((await wireless.pair('192.168.1.20:37123', code)).ok, false, code);
  }
  assert.equal((await wireless.pair('-bad', '123456')).ok, false);
  assert.equal(calls.length, 0);
});

test('pair treats failure text as failure', async () => {
  const { wireless } = fake(() => ({ code: 0, stdout: 'Failed to pair to 192.168.1.20:37123\n', stderr: '' }));
  const result = await wireless.pair('192.168.1.20:37123', '123456');
  assert.equal(result.ok, false);
  assert.match(result.message, /Failed/);
});

test('goWireless reads wlan0 IP, restarts tcpip and connects', async () => {
  const { wireless, calls } = fake((args) => {
    if (args.includes('shell')) return { code: 0, stdout: '3: wlan0: inet 192.168.1.20/24 brd 192.168.1.255 scope global wlan0\n', stderr: '' };
    if (args.includes('tcpip')) return { code: 0, stdout: 'restarting in TCP mode port: 5555\n', stderr: '' };
    return { code: 0, stdout: 'connected to 192.168.1.20:5555\n', stderr: '' };
  });
  const result = await wireless.goWireless('R58M123');
  assert.equal(result.ok, true);
  assert.equal(result.serial, '192.168.1.20:5555');
  assert.deepEqual(calls, [
    ['-s', 'R58M123', 'shell', 'ip', '-4', 'addr', 'show', 'wlan0'],
    ['-s', 'R58M123', 'tcpip', '5555'],
    ['connect', '192.168.1.20:5555'],
  ]);
});

test('goWireless retries connect up to 5 times with delays', async () => {
  let connects = 0;
  const { wireless, calls, delays } = fake((args) => {
    if (args.includes('shell')) return { code: 0, stdout: 'inet 10.0.0.5/24 scope global wlan0\n', stderr: '' };
    if (args.includes('tcpip')) return { code: 0, stdout: 'restarting in TCP mode port: 5555\n', stderr: '' };
    connects++;
    return connects < 3
      ? { code: 0, stdout: 'cannot connect to 10.0.0.5:5555: Connection refused\n', stderr: '' }
      : { code: 0, stdout: 'connected to 10.0.0.5:5555\n', stderr: '' };
  });
  const result = await wireless.goWireless('emulator-5554');
  assert.equal(result.ok, true);
  assert.equal(connects, 3);
  assert.deepEqual(delays, [1000, 1000]);
  assert.equal(calls.filter((c) => c[0] === 'connect').length, 3);
});

test('goWireless gives up after 5 failed connects', async () => {
  const { wireless, delays } = fake((args) => {
    if (args.includes('shell')) return { code: 0, stdout: 'inet 10.0.0.5/24\n', stderr: '' };
    if (args.includes('tcpip')) return { code: 0, stdout: 'ok\n', stderr: '' };
    return { code: 0, stdout: 'cannot connect to 10.0.0.5:5555\n', stderr: '' };
  });
  const result = await wireless.goWireless('emulator-5554');
  assert.equal(result.ok, false);
  assert.deepEqual(delays, [1000, 1000, 1000, 1000]);
});

test('goWireless rejects bad serial and missing wlan0 IP without tcpip', async () => {
  const { wireless, calls } = fake((args) => {
    if (args.includes('shell')) return { code: 0, stdout: '3: wlan0: DOWN\n', stderr: '' };
    return { code: 0, stdout: 'ok\n', stderr: '' };
  });
  assert.equal((await wireless.goWireless('-s')).ok, false);
  assert.equal(calls.length, 0);
  const result = await wireless.goWireless('phone1');
  assert.equal(result.ok, false);
  assert.match(result.message, /wlan0/);
  assert.equal(calls.some((c) => c.includes('tcpip')), false);
});
