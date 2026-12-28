import test from 'node:test';
import assert from 'node:assert/strict';
import { createSavedPhones, dropDuplicateDevices, normalizeSavedPhones, parseMdnsConnectPort } from './savedPhones.ts';
import type { WirelessCmdResult, WirelessResult } from './deviceWireless.ts';

function setup(opts: { stored?: unknown; adb?: (a: string[]) => WirelessCmdResult; connect?: (a: string) => WirelessResult; pair?: (a: string, c: string) => WirelessResult } = {}) {
  const store = new Map<string, unknown>(opts.stored === undefined ? [] : [['savedPhones', opts.stored]]);
  const calls: string[][] = [];
  const phones = createSavedPhones({
    get: async (k) => store.get(k) ?? null,
    set: async (k, v) => { store.set(k, v); },
    adb: async (args) => { calls.push([...args]); return opts.adb ? opts.adb(args) : { code: 0, stdout: '', stderr: '' }; },
    connect: async (a) => opts.connect ? opts.connect(a) : { ok: true, message: 'connected', serial: a },
    pair: async (a, c) => opts.pair ? opts.pair(a, c) : { ok: true, message: 'paired' },
    delay: async () => {},
  });
  return { phones, store, calls };
}

test('save upserts by address with model name', async () => {
  const { phones, store } = setup({ adb: () => ({ code: 0, stdout: 'Pixel 8\r\n', stderr: '' }) });
  await phones.save('192.168.1.20:5555');
  await phones.save('192.168.1.20:5555');
  assert.deepEqual(store.get('savedPhones'), [{ address: '192.168.1.20:5555', name: 'Pixel 8' }]);
});

const ADB_FIXTURE = `$ adb devices -l
List of devices attached
127.0.0.1:16000        device product:WW_X00TD model:ZenFone_Max_Pro_M1 device:ASUS_X00T_2 transport_id:3
127.0.0.1:16001        device product:lavender model:Redmi_Note_7 device:lavender transport_id:4
adb-aaaabbbbccccdddd-otqkSj._adb-tls-connect._tcp device product:obsidian_global model:24116RACCG device:obsidian transport_id:2
emulator-5554          offline transport_id:369

$ adb mdns services
List of discovered mdns services
adb-11112222-e2xqmX\t_adb._tcp\t192.168.1.55:5555
adb-aaaabbbbccccdddd-otqkSj\t_adb-tls-connect._tcp\t192.168.1.12:32999
adb-aaaabbbbccccdddd-otqkSj\t_adb._tcp\t192.168.1.12:5555
adb-33334444-7BUl5h\t_adb-tls-connect._tcp\t192.168.1.13:40049
`;
function adbFixture() {
  const sections = ADB_FIXTURE.split(/\r?\n\r?\n/);
  const devices = sections.find((s) => s.includes('adb devices'))!.split('\n').slice(1).join('\n');
  const mdns = sections.find((s) => s.includes('adb mdns'))!.split('\n').slice(1).join('\n');
  return { devices, mdns };
}

test('list merges saved, connected and nearby once, from the inline adb fixture', async () => {
  const { devices, mdns } = await adbFixture();
  const { phones, store } = setup({
    stored: [
      { address: '192.168.1.12:11111', name: 'Old Port Name', id: 'aaaabbbbccccdddd' },
      { address: '192.168.9.9:5555', name: 'Away Phone' },
    ],
    adb: (a) => {
      if (a[0] === 'devices') return { code: 0, stdout: devices, stderr: '' };
      if (a[0] === 'mdns') return { code: 0, stdout: mdns, stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    },
  });
  const { phones: list } = await phones.list();
  assert.deepEqual(list, [
    { id: '127.0.0.1:16000', name: 'ZenFone Max Pro M1', address: '127.0.0.1:16000', serial: '127.0.0.1:16000', pairing: '', kind: 'server', state: 'connected', connected: true },
    { id: '127.0.0.1:16001', name: 'Redmi Note 7', address: '127.0.0.1:16001', serial: '127.0.0.1:16001', pairing: '', kind: 'server', state: 'connected', connected: true },
    { id: 'aaaabbbbccccdddd', name: '24116RACCG', address: '192.168.1.12:32999', serial: 'adb-aaaabbbbccccdddd-otqkSj._adb-tls-connect._tcp', pairing: '', kind: 'wifi', state: 'connected', connected: true },
    { id: 'emulator-5554', name: 'emulator-5554', address: 'emulator-5554', serial: 'emulator-5554', pairing: '', kind: 'emulator', state: 'offline', connected: false },
    { id: '192.168.9.9', name: 'Away Phone', address: '192.168.9.9:5555', serial: '192.168.9.9:5555', pairing: '', kind: 'wifi', state: 'saved', connected: false },
    { id: '11112222', name: '11112222', address: '192.168.1.55:5555', serial: 'adb-11112222-e2xqmX', pairing: '', kind: 'wifi', state: 'nearby', connected: false },
    { id: '33334444', name: '33334444', address: '192.168.1.13:40049', serial: 'adb-33334444-7BUl5h', pairing: '', kind: 'wifi', state: 'unpaired', connected: false },
  ]);
  // The connected Wi-Fi phone is auto-saved at its current (mDNS TLS) address; servers are not saved.
  assert.deepEqual(store.get('savedPhones'), [
    { address: '192.168.1.12:32999', name: '24116RACCG', id: 'aaaabbbbccccdddd' },
    { address: '192.168.9.9:5555', name: 'Away Phone' },
  ]);
});

test('list includes a connected USB phone', async () => {
  const { phones } = setup({
    adb: (a) => a[0] === 'devices' ? { code: 0, stdout: 'List of devices attached\nR58M123\tdevice product:x model:Galaxy_S23 device:y\n', stderr: '' } : { code: 0, stdout: '', stderr: '' },
  });
  assert.deepEqual(await phones.list(), { phones: [
    { id: 'R58M123', name: 'Galaxy S23', address: 'R58M123', serial: 'R58M123', pairing: '', kind: 'usb', state: 'connected', connected: true },
  ] });
});

test('savePair saves a successful pair at the mDNS connect port, not the pairing port', async () => {
  const { mdns } = await adbFixture();
  const { phones, store } = setup({
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: mdns, stderr: '' } : { code: 0, stdout: 'Phone X\n', stderr: '' },
  });
  const r = await phones.savePair('192.168.1.13:40001', { ok: true, message: 'paired' });
  assert.equal(r.ok, true);
  assert.equal(r.serial, '192.168.1.13:40049');
  assert.deepEqual(store.get('savedPhones'), [{ address: '192.168.1.13:40049', name: 'Phone X', id: '33334444' }]);
});

test('connect falls back to mdns port and updates entry', async () => {
  const { phones, store, calls } = setup({
    stored: [{ address: '192.168.1.20:40123', name: 'Pixel 8' }],
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: 'adb-XYZ._adb-tls-connect._tcp\t192.168.1.20:37123\n', stderr: '' } : { code: 0, stdout: '', stderr: '' },
    connect: (a) => a.endsWith(':40123') ? { ok: false, message: 'cannot connect' } : { ok: true, message: 'connected', serial: a },
  });
  const r = await phones.connect('192.168.1.20:40123');
  assert.equal(r.ok, true); assert.equal(r.serial, '192.168.1.20:37123');
  assert.deepEqual(store.get('savedPhones'), [{ address: '192.168.1.20:37123', name: 'Pixel 8' }]);
  assert.ok(calls.some((c) => c.join(' ') === 'mdns services'));
});

test('list shows unauthorized and offline devices with connected=false, and a connected emulator', async () => {
  const { phones } = setup({
    adb: (a) => a[0] === 'devices' ? { code: 0, stdout: 'List of devices attached\nUSB123\tunauthorized\n192.168.1.30:5555\toffline\nemulator-5556\tdevice product:sdk model:Pixel_8 device:emulator64x transport_id:1\nemulator-5554\toffline transport_id:369\n', stderr: '' } : { code: 0, stdout: '', stderr: '' },
  });
  assert.deepEqual(await phones.list(), { phones: [
    { id: 'USB123', name: 'USB123', address: 'USB123', serial: 'USB123', pairing: '', kind: 'usb', state: 'unauthorized', connected: false },
    { id: '192.168.1.30', name: '192.168.1.30', address: '192.168.1.30:5555', serial: '192.168.1.30:5555', pairing: '', kind: 'wifi', state: 'offline', connected: false },
    { id: 'emulator-5556', name: 'Pixel 8', address: 'emulator-5556', serial: 'emulator-5556', pairing: '', kind: 'emulator', state: 'connected', connected: true },
    { id: 'emulator-5554', name: 'emulator-5554', address: 'emulator-5554', serial: 'emulator-5554', pairing: '', kind: 'emulator', state: 'offline', connected: false },
  ] });
});

test('connect finds new port by hardware id first when the IP changed', async () => {
  const { phones, store } = setup({
    stored: [{ address: '192.168.1.20:40123', name: 'Pixel 8', id: 'aaaabbbbccccdddd' }],
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: 'adb-99998888-other\t_adb-tls-connect._tcp\t192.168.1.20:39999\nadb-aaaabbbbccccdddd-otqkSj\t_adb-tls-connect._tcp\t192.168.5.77:37123\n', stderr: '' } : { code: 0, stdout: '', stderr: '' },
    connect: (a) => a === '192.168.5.77:37123' ? { ok: true, message: 'connected', serial: a } : { ok: false, message: 'cannot connect' },
  });
  const r = await phones.connect('192.168.1.20:40123');
  assert.equal(r.ok, true); assert.equal(r.serial, '192.168.5.77:37123');
  assert.deepEqual(store.get('savedPhones'), [{ address: '192.168.5.77:37123', name: 'Pixel 8', id: 'aaaabbbbccccdddd' }]);
});

test('forget removes entry and disconnects', async () => {
  const { phones, store, calls } = setup({ stored: [{ address: '192.168.1.20:5555', name: 'P' }] });
  const r = await phones.forget('192.168.1.20:5555');
  assert.equal(r.ok, true);
  assert.deepEqual(store.get('savedPhones'), []);
  assert.ok(calls.some((c) => c.join(' ') === 'disconnect 192.168.1.20:5555'));
});

test('normalize drops invalid entries; mdns parser matches host', () => {
  assert.deepEqual(normalizeSavedPhones([{ address: 'bad', name: 'x' }, null, { address: 'a:1', name: '' }]), [{ address: 'a:1', name: 'a' }]);
  assert.equal(parseMdnsConnectPort('x._adb-tls-connect._tcp 10.0.0.9:40000\n', '192.168.1.20'), null);
  assert.equal(parseMdnsConnectPort('x._adb-tls-connect._tcp 192.168.1.20:37123', '192.168.1.20'), 37123);
});

const MDNS_TXT = `$ adb mdns services (pairing window open on the first phone)
List of discovered mdns services
adb-aabb1122-7BUl5h	_adb-tls-connect._tcp	192.168.1.13:40049
adb-R5AAAA0BBBB-6gF0x1	_adb-tls-connect._tcp	192.168.1.24:41653
adb-11112222-e2xqmX	_adb._tcp	192.168.1.55:5555
`;

test('list from adb mdns services: tls-connect phones are unpaired, plain _adb is nearby', async () => {
  const { phones } = setup({
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: MDNS_TXT, stderr: '' } : { code: 0, stdout: 'List of devices attached\n', stderr: '' },
  });
  assert.deepEqual(await phones.list(), { phones: [
    { id: 'aabb1122', name: 'aabb1122', address: '192.168.1.13:40049', serial: 'adb-aabb1122-7BUl5h', pairing: '', kind: 'wifi', state: 'unpaired', connected: false },
    { id: 'R5AAAA0BBBB', name: 'R5AAAA0BBBB', address: '192.168.1.24:41653', serial: 'adb-R5AAAA0BBBB-6gF0x1', pairing: '', kind: 'wifi', state: 'unpaired', connected: false },
    { id: '11112222', name: '11112222', address: '192.168.1.55:5555', serial: 'adb-11112222-e2xqmX', pairing: '', kind: 'wifi', state: 'nearby', connected: false },
  ] });
});

test('list fills pairing from _adb-tls-pairing service of same hardware id', async () => {
  const mdns = MDNS_TXT + 'adb-aabb1122-9zZ9zZ\t_adb-tls-pairing._tcp\t192.168.1.13:37123\n';
  const { phones } = setup({
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: mdns, stderr: '' } : { code: 0, stdout: 'List of devices attached\n', stderr: '' },
  });
  const { phones: list } = await phones.list();
  assert.equal(list.length, 3);
  assert.equal(list[0].pairing, '192.168.1.13:37123');
  assert.equal(list[0].state, 'unpaired');
});

test('pair by id: fresh pairing address, waits for connect port, connects and saves', async () => {
  let mdnsCalls = 0;
  const pairedAt: string[] = [];
  const connectedAt: string[] = [];
  const { phones, store } = setup({
    adb: (a) => {
      if (a[0] !== 'mdns') return { code: 0, stdout: 'Pixel 8\n', stderr: '' };
      mdnsCalls++;
      // First lookup: pairing window only for aabb1122. Later: its connect port appears.
      const text = mdnsCalls < 3
        ? 'adb-aabb1122-9zZ9zZ\t_adb-tls-pairing._tcp\t192.168.1.13:37123\n'
        : MDNS_TXT;
      return { code: 0, stdout: text, stderr: '' };
    },
    pair: (addr, code) => { pairedAt.push(`${addr}:${code}`); return { ok: true, message: 'Successfully paired' }; },
    connect: (a) => { connectedAt.push(a); return { ok: true, message: 'connected', serial: a }; },
  });
  const r = await phones.pair('aabb1122', '123456');
  assert.equal(r.ok, true);
  assert.equal(r.message, 'Paired and connected.');
  assert.equal(r.serial, '192.168.1.13:40049');
  assert.deepEqual(pairedAt, ['192.168.1.13:37123:123456']);
  assert.deepEqual(connectedAt, ['192.168.1.13:40049']);
  assert.deepEqual(store.get('savedPhones'), [{ address: '192.168.1.13:40049', name: 'Pixel 8', id: 'aabb1122' }]);
});

test('pairAndConnect (form) pairs at pairing port, finds connect port by host, spaced code normalized', async () => {
  const pairedAt: string[] = [], connectedAt: string[] = [];
  const { phones, store } = setup({
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: MDNS_TXT, stderr: '' } : { code: 0, stdout: 'Pixel 8\n', stderr: '' },
    pair: (addr, code) => { pairedAt.push(`${addr}:${code}`); return { ok: true, message: 'Successfully paired' }; },
    connect: (a) => { connectedAt.push(a); return { ok: true, message: 'connected', serial: a }; },
  });
  const r = await phones.pairAndConnect('192.168.1.13:37123', '123 456');
  assert.equal(r.ok, true); assert.equal(r.serial, '192.168.1.13:40049');
  assert.deepEqual(pairedAt, ['192.168.1.13:37123:123456']);
  assert.deepEqual(connectedAt, ['192.168.1.13:40049']);
  assert.equal((store.get('savedPhones') as any)[0].address, '192.168.1.13:40049');
});

test('dropDuplicateDevices: adb-<id> and IP:port of same phone collapse; online > keep > adb-', () => {
  const mdns = 'adb-aaaabbbbccccdddd-otqkSj\t_adb-tls-connect._tcp\t192.168.1.12:32999\n';
  const mk = (serial: string, state: string) => ({ serial, state, model: '' });
  const ipOffline = mk('192.168.1.12:32999', 'offline'), adbOnline = mk('adb-aaaabbbbccccdddd-otqkSj._adb-tls-connect._tcp', 'device');
  assert.deepEqual(dropDuplicateDevices([ipOffline, adbOnline], mdns).map((d) => d.serial), [adbOnline.serial]);
  const ipOnline = mk('192.168.1.12:32999', 'device'), adbOffline = mk('adb-aaaabbbbccccdddd-otqkSj._adb-tls-connect._tcp', 'offline');
  assert.deepEqual(dropDuplicateDevices([adbOffline, ipOnline], mdns).map((d) => d.serial), [ipOnline.serial]); // online beats adb-
  // keep beats adb- when both offline
  assert.deepEqual(dropDuplicateDevices([adbOffline, ipOffline], mdns, ipOffline.serial).map((d) => d.serial), [ipOffline.serial]);
  // without keep, both offline: adb- wins
  assert.deepEqual(dropDuplicateDevices([ipOffline, adbOffline], mdns).map((d) => d.serial), [adbOffline.serial]);
  // unrelated devices untouched
  assert.equal(dropDuplicateDevices([mk('R58M1', 'device'), mk('emulator-5554', 'device')], mdns).length, 2);
});

test('connectById/pairAndConnect: already online in adb returns its serial without connecting', async () => {
  const mdns = 'adb-aabb1122-9zZ9zZ\t_adb-tls-connect._tcp\t192.168.1.13:40049\n';
  let connects = 0;
  const { phones } = setup({
    adb: (a) => {
      if (a[0] === 'devices') return { code: 0, stdout: 'List of devices attached\nadb-aabb1122-9zZ9zZ._adb-tls-connect._tcp\tdevice product:x model:Pixel device:y\n', stderr: '' };
      if (a[0] === 'mdns') return { code: 0, stdout: mdns, stderr: '' };
      return { code: 0, stdout: 'Pixel\n', stderr: '' };
    },
    connect: (addr) => { connects++; return { ok: true, message: 'connected', serial: addr }; },
  });
  const r1 = await phones.connectById('aabb1122');
  assert.equal(r1.ok, true); assert.equal(r1.serial, 'adb-aabb1122-9zZ9zZ._adb-tls-connect._tcp'); assert.equal(connects, 0);
  const r2 = await phones.pairAndConnect('192.168.1.13:37123', '123456');
  assert.equal(r2.ok, true); assert.equal(r2.serial, 'adb-aabb1122-9zZ9zZ._adb-tls-connect._tcp'); assert.equal(connects, 0);
});

test('pair by id fails without a fresh pairing service, without calling pair', async () => {
  let pairCalls = 0;
  const { phones } = setup({
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: MDNS_TXT, stderr: '' } : { code: 0, stdout: '', stderr: '' },
    pair: () => { pairCalls++; return { ok: true, message: 'paired' }; },
  });
  const r = await phones.pair('aabb1122', '123456');
  assert.equal(r.ok, false);
  assert.equal(pairCalls, 0);
});

test('connect by id always resolves the address fresh from mDNS', async () => {
  const connectedAt: string[] = [];
  const { phones, store } = setup({
    stored: [{ address: '192.168.1.99:11111', name: 'Pixel 8', id: 'aabb1122' }],
    adb: (a) => a[0] === 'mdns' ? { code: 0, stdout: MDNS_TXT, stderr: '' } : { code: 0, stdout: '', stderr: '' },
    connect: (a) => { connectedAt.push(a); return a === '192.168.1.13:40049' ? { ok: true, message: 'connected', serial: a } : { ok: false, message: 'cannot connect' }; },
  });
  const r = await phones.connectById('aabb1122');
  assert.equal(r.ok, true);
  assert.deepEqual(connectedAt, ['192.168.1.13:40049']);
  assert.deepEqual(store.get('savedPhones'), [{ address: '192.168.1.13:40049', name: 'Pixel 8', id: 'aabb1122' }]);
});

test('connect by id also reaches a phone that only announces the plain adb port', async () => {
  const tried: string[] = []
  const phones = createSavedPhones({
    get: async () => [],
    set: async () => {},
    adb: async () => ({ code: 0, stdout: 'List of discovered mdns services\nadb-11112222-e2xqmX\t_adb._tcp\t192.168.1.55:5555\n', stderr: '' }),
    connect: async (address) => { tried.push(address); return { ok: true, message: 'connected to ' + address, serial: address } }
  })
  const result = await phones.connectById('11112222')
  if (!result.ok || tried[0] !== '192.168.1.55:5555') throw new Error(JSON.stringify({ result, tried }))
})
