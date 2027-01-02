import { SSH_TARGET_RE, SERIAL_RE } from './validate.ts';
export interface CmdResult { code: number; stdout: string; stderr: string }
export interface HostLink { target: string; serial: string; localPort: number; remoteHost: string; remotePort: number; forwarded: boolean; switched: boolean }
export interface HostsSaved { hosts: string[]; links: HostLink[] }
export interface HostDevice { serial: string; state: string; model: string; localSerial: string | null; localState: string | null }
export interface HostsList extends HostsSaved { names: Record<string, string> }
export interface HostDeps {
  ssh(target: string, command: string): Promise<CmdResult>
  sshConfig?(target: string): Promise<CmdResult>
  adb(args: string[]): Promise<CmdResult>
  startTunnel(sshArgs: string[]): void
  processListing(): Promise<string>
  kill(pid: number): void
  portOpen(port: number): Promise<boolean>
  delay(ms: number): Promise<void>
  load(): Promise<HostsSaved>
  now?(): number
  save(value: HostsSaved): Promise<void>
}


function tunnelArgs(link: HostLink): string[] {
  return [
    '-N',
    '-L',
    `127.0.0.1:${link.localPort}:${link.remoteHost}:${link.remotePort}`,
    '-o',
    'ServerAliveInterval=30',
    '-o',
    'ServerAliveCountMax=3',
    '-o',
    'ExitOnForwardFailure=yes',
    '-o',
    'BatchMode=yes',
    '--',
    link.target,
  ];
}

export function findForwardPid(listing: string, link: HostLink): number | null {
  const expected = tunnelArgs(link).join(' ');
  for (const line of listing.split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\s+(.+)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const cmd = m[2];
    const em = cmd.match(/^("([^"]*)"|'([^']*)'|(\S+))\s+([\s\S]*)$/);
    if (!em) continue;
    const exe = em[2] ?? em[3] ?? em[4] ?? '';
    const base = exe.split(/[\\/]/).pop()?.toLowerCase();
    if (base !== 'ssh' && base !== 'ssh.exe') continue;
    const rest = (em[5] ?? '').replace(/\s+/g, ' ').trim();
    if (rest === expected) return pid;
  }
  return null;
}

export function parseSshConfig(stdout: string, fallback: string): string {
  let user = '', hostname = '', port = '';
  for (const line of stdout.split(/\r?\n/)) {
    const m = line.trim().match(/^(hostname|user|port)\s+(.+)$/i);
    if (!m) continue;
    const v = m[2].trim().split(/\s+/)[0];
    if (m[1].toLowerCase() === 'hostname') hostname = v;
    else if (m[1].toLowerCase() === 'user') user = v;
    else port = v;
  }
  if (!hostname) return fallback;
  const base = user ? `${user}@${hostname}` : hostname;
  return port && port !== '22' ? `${base}:${port}` : base;
}

function parseState(stdout: string, serial: string): string | null {
  for (const line of stdout.split(/\r?\n/)) {
    const s = line.trim();
    if (!s || s.startsWith('List of devices')) continue;
    const tokens = s.split(/\s+/);
    if (tokens[0] === serial) return tokens[1] ?? '';
  }
  return null;
}

export function createDeviceHosts(deps: HostDeps) {
  const remote = (target: string, serial: string | undefined, args: string[]) => {
    const parts: string[] = [];
    if (serial) parts.push('-s', `'${serial}'`);
    parts.push(...args);
    return deps.ssh(
      target,
      `A=$(command -v adb || echo "$HOME/Android/Sdk/platform-tools/adb"); "$A" ${parts.join(' ')}`,
    );
  };

  const now = () => deps.now?.() ?? Date.now();
  const backoff = new Map<string, { until: number; delay: number }>();
  let knownLinks: HostLink[] | null = null;
  const linkKey = (target: string, serial: string) => `${target}\u0000${serial}`;
  const loadSaved = async (): Promise<HostsSaved> => { const v = await deps.load(); knownLinks = v.links; return v; };
  const saveSaved = async (v: HostsSaved): Promise<void> => { await deps.save(v); knownLinks = v.links; };
  const noteFailure = (target: string, serial: string) => {
    const k = linkKey(target, serial); const prev = backoff.get(k);
    const delay = prev ? Math.min(prev.delay * 2, 600_000) : 60_000;
    backoff.set(k, { until: now() + delay, delay });
  };
  const clearBackoff = (target: string, serial: string) => backoff.delete(linkKey(target, serial));
  const isGoodState = (state: string | null) => state === 'device' || state === 'unauthorized';
  const disconnectId = async (id: string) => { try { await deps.adb(['disconnect', id]); } catch {} };
  const deadSeen = new Set<string>();
  const isBackedOff = (target: string, serial: string) => (backoff.get(linkKey(target, serial))?.until ?? 0) > now();
  /** False when nothing is due: no known links, or every known link is in backoff. Unknown (never loaded) counts as due. */
  const restorePending = (): boolean => {
    if (knownLinks === null) return true;
    return knownLinks.some((l) => !isBackedOff(l.target, l.serial));
  };
  const nameCache = new Map<string, string>();
  const resolveName = async (target: string): Promise<string> => {
    const cached = nameCache.get(target);
    if (cached !== undefined) return cached;
    let name = target;
    if (deps.sshConfig) {
      try {
        const res = await deps.sshConfig(target);
        if (res.code === 0) name = parseSshConfig(res.stdout, target);
      } catch {}
    }
    nameCache.set(target, name);
    return name;
  };

  /** `alsoUsed`: servers of synced projects, listed even when they were never added here. */
  const list = async (alsoUsed: readonly string[] = []): Promise<HostsList> => {
    const saved = await loadSaved();
    const names: Record<string, string> = {};
    const hosts = [...new Set([...saved.hosts, ...alsoUsed])];
    await Promise.all(hosts.map(async (h) => { names[h] = await resolveName(h); }));
    return { ...saved, hosts, names };
  };

  const add = async (target: string): Promise<{ ok: boolean; message: string }> => {
    const t = target.trim();
    if (!SSH_TARGET_RE.test(t)) return { ok: false, message: 'Invalid target' };
    nameCache.delete(t);
    const saved = await loadSaved();
    if (!saved.hosts.includes(t)) {
      saved.hosts.push(t);
      await saveSaved(saved);
    }
    return { ok: true, message: 'Added' };
  };

  const scan = async (target: string, alsoUsed: readonly string[] = []): Promise<{ ok: boolean; message: string; devices: HostDevice[] }> => {
    const t = target.trim();
    if (!SSH_TARGET_RE.test(t)) return { ok: false, message: 'Invalid target', devices: [] };
    const saved = await loadSaved();
    if (!saved.hosts.includes(t) && !alsoUsed.includes(t)) return { ok: false, message: 'Host not saved', devices: [] };
    const res = await remote(t, undefined, ['devices', '-l']);
    if (res.code !== 0) {
      return { ok: false, message: res.stderr || res.stdout || 'Scan failed', devices: [] };
    }
    let localOut = '';
    try { localOut = (await deps.adb(['devices'])).stdout; } catch {}
    const devices: HostDevice[] = [];
    for (const line of res.stdout.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith('List of devices') || /daemon/i.test(s)) continue;
      const tokens = s.split(/\s+/);
      const serial = tokens[0];
      const state = tokens[1] ?? '';
      if (!SERIAL_RE.test(serial)) continue;
      const modelMatch = s.match(/(?:^|\s)model:(\S+)/);
      const link = saved.links.find((l) => l.target === t && l.serial === serial);
      devices.push({
        serial,
        state,
        model: modelMatch ? modelMatch[1] : '',
        localSerial: link ? `127.0.0.1:${link.localPort}` : null,
        localState: link ? parseState(localOut, `127.0.0.1:${link.localPort}`) : null,
      });
    }
    return { ok: true, message: 'Scanned', devices };
  };

  const disconnect = async (target: string, serial: string): Promise<{ ok: boolean; message: string }> => {
    const t = target.trim();
    const s = serial.trim();
    if (!SSH_TARGET_RE.test(t) || !SERIAL_RE.test(s)) return { ok: false, message: 'Invalid target or serial' };
    const saved0 = await loadSaved();
    if (!saved0.hosts.includes(t)) return { ok: false, message: 'Host not saved' };
    const link = saved0.links.find((l) => l.target === t && l.serial === s);
    if (!link) return { ok: true, message: 'Not connected' };

    let usbOk = true;
    try { await deps.adb(['disconnect', `127.0.0.1:${link.localPort}`]); } catch {}
    try {
      const listing = await deps.processListing();
      const pid = findForwardPid(listing, link);
      if (pid !== null) deps.kill(pid);
    } catch {}
    if (link.forwarded) {
      try { await remote(t, s, ['forward', '--remove', `tcp:${link.remotePort}`]); } catch {}
    }
    if (link.switched) {
      try {
        const r = await remote(t, s, ['usb']);
        usbOk = r.code === 0;
      } catch {
        usbOk = false;
      }
    }
    if (link.switched && !usbOk) {
      return {
        ok: false,
        message: 'Could not switch the phone back to USB mode; its network adb port may still be open. Press Disconnect again.',
      };
    }
    const saved = await loadSaved();
    saved.links = saved.links.filter((l) => !(l.target === t && l.serial === s));
    await saveSaved(saved);
    return { ok: true, message: 'Disconnected' };
  };

  const remove = async (target: string): Promise<{ ok: boolean; message: string }> => {
    const t = target.trim();
    if (!SSH_TARGET_RE.test(t)) return { ok: false, message: 'Invalid target' };
    const saved0 = await loadSaved();
    if (!saved0.hosts.includes(t)) return { ok: false, message: 'Host not found' };
    for (const link of saved0.links.filter((l) => l.target === t)) {
      await disconnect(t, link.serial);
    }
    nameCache.delete(t);
    const saved = await loadSaved();
    saved.hosts = saved.hosts.filter((h) => h !== t);
    saved.links = saved.links.filter((l) => l.target !== t);
    await saveSaved(saved);
    return { ok: true, message: 'Removed' };
  };

  const connect = async (target: string, serial: string, alsoUsed: readonly string[] = []): Promise<{ ok: boolean; message: string; localSerial: string | null }> => {
    const t = target.trim();
    const s = serial.trim();
    if (!SSH_TARGET_RE.test(t) || !SERIAL_RE.test(s)) {
      return { ok: false, message: 'Invalid target or serial', localSerial: null };
    }
    clearBackoff(t, s);
    let saved = await loadSaved();
    if (!saved.hosts.includes(t)) {
      if (!alsoUsed.includes(t)) return { ok: false, message: 'Host not saved', localSerial: null };
      saved.hosts.push(t);
      await saveSaved(saved);
    }
    // Disconnect puts the phone back in USB mode and adbd restarts, so it is missing for a few seconds.
    const waitForPhone = async () => {
      let sc = await scan(t, alsoUsed);
      for (let i = 0; i < 8 && sc.ok && sc.devices.find((d) => d.serial === s)?.state !== 'device'; i++) {
        if (sc.devices.find((d) => d.serial === s)?.state === 'unauthorized') break;
        await deps.delay(1500);
        sc = await scan(t, alsoUsed);
      }
      return sc;
    };
    const sc = await waitForPhone();
    if (!sc.ok) return { ok: false, message: sc.message, localSerial: null };
    const dev = sc.devices.find((d) => d.serial === s);
    if (!dev) return { ok: false, message: `Device ${s} not found`, localSerial: null };
    if (dev.state !== 'device') return { ok: false, message: `Device is ${dev.state}`, localSerial: null };

    const existing = saved.links.find((l) => l.target === t && l.serial === s);
    if (existing) {
      const local = await deps.adb(['devices']);
      const st = parseState(local.stdout, `127.0.0.1:${existing.localPort}`);
      if (st === 'device') {
        return { ok: true, message: 'Already connected', localSerial: `127.0.0.1:${existing.localPort}` };
      }
      await disconnect(t, s);
      await deps.delay(1500);
      await waitForPhone();
      saved = await loadSaved();
    }

    let remoteHost = '127.0.0.1';
    let remotePort = 0;
    let forwarded = false;
    let switched = false;
    let linkSaved: HostLink | null = null;

    try {
      const emu = s.match(/^emulator-(\d+)$/);
      const ip = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/);
      if (emu) {
        remotePort = Number(emu[1]) + 1;
      } else if (ip) {
        remoteHost = ip[1];
        remotePort = Number(ip[2]);
      } else {
        const prop = await remote(t, s, ['shell', 'getprop', 'service.adb.tcp.port']);
        if (prop.code !== 0) throw new Error(prop.stderr || prop.stdout || 'getprop failed');
        const p = Number(prop.stdout.trim());
        let devicePort: number;
        if (Number.isInteger(p) && p > 0) {
          devicePort = p;
        } else {
          const tcp = await remote(t, s, ['tcpip', '5555']);
          switched = true;
          await deps.delay(3000); // adbd restarts; wait-for-device can return before it goes away
          if (tcp.code !== 0) throw new Error(tcp.stderr || tcp.stdout || 'tcpip failed');
          const wait = await remote(t, s, ['wait-for-device']);
          if (wait.code !== 0) throw new Error(wait.stderr || wait.stdout || 'wait-for-device failed');
          devicePort = 5555;
        }
        const fwd = await remote(t, s, ['forward', 'tcp:0', `tcp:${devicePort}`]);
        if (fwd.code !== 0) throw new Error(fwd.stderr || fwd.stdout || 'forward failed');
        const fp = Number(fwd.stdout.trim());
        if (!Number.isInteger(fp) || fp <= 0) throw new Error('Invalid forward port');
        remotePort = fp;
        forwarded = true;
      }

      saved = await loadSaved();
      let localPort: number | null = null;
      for (let p = 16000; p <= 16099; p++) {
        if (!saved.links.some((l) => l.localPort === p) && !(await deps.portOpen(p))) {
          localPort = p;
          break;
        }
      }
      if (localPort === null) throw new Error('No free local port');

      const link: HostLink = {
        target: t,
        serial: s,
        localPort,
        remoteHost,
        remotePort,
        forwarded,
        switched,
      };
      linkSaved = link;
      saved.links.push(link);
      await saveSaved(saved);
      deps.startTunnel(tunnelArgs(link));

      let open = false;
      for (let i = 0; i < 20; i++) {
        if (await deps.portOpen(localPort)) {
          open = true;
          break;
        }
        if (i < 19) await deps.delay(300);
      }
      if (!open) {
        await disconnect(t, s);
        return { ok: false, message: 'Tunnel did not open', localSerial: null };
      }

      const localSerial = `127.0.0.1:${localPort}`;
      await deps.adb(['connect', localSerial]);
      // adb lists a fresh TCP device as offline for a moment; wait it out, and retry the connect once halfway.
      let st: string | null = null;
      for (let attempt = 0; attempt < 8; attempt++) {
        st = parseState((await deps.adb(['devices'])).stdout, localSerial);
        if (st === 'device' || st === 'unauthorized') break;
        if (attempt === 3) {
          await deps.adb(['disconnect', localSerial]);
          await deps.adb(['connect', localSerial]);
        }
        await deps.delay(1000);
      }
      if (st === 'device') return { ok: true, message: 'Connected', localSerial };
      if (st === 'unauthorized') {
        return {
          ok: true,
          message: 'Approve the USB debugging prompt on the phone, then press Refresh Devices.',
          localSerial,
        };
      }
      if (!isGoodState(st)) await disconnectId(localSerial);
      return {
        ok: false,
        message: st === 'offline' ? 'Device stays offline. Unlock the phone and approve the USB debugging prompt if it shows, then press Reconnect. If it never shows, the server\'s adb may have lost the device: press Reconnect after replugging it.' : `Device is ${st ?? 'not listed'}`,
        localSerial,
      };
    } catch (err) {
      if (linkSaved) {
        await disconnect(t, s);
      } else {
        if (forwarded && remotePort > 0) {
          try { await remote(t, s, ['forward', '--remove', `tcp:${remotePort}`]); } catch {}
        }
        if (switched) {
          try { await remote(t, s, ['usb']); } catch {}
        }
      }
      return { ok: false, message: err instanceof Error ? err.message : String(err), localSerial: null };
    }
  };

  let restoreInFlight: Promise<boolean> | null = null;
  const restore = (): Promise<boolean> => {
    if (restoreInFlight) return restoreInFlight;
    const p = (async () => {
      try {
        const saved = await loadSaved();
        if (saved.links.length === 0) return false;
        const devices = await deps.adb(['devices']);
        let restored = false;
        for (const link of saved.links) {
          const id = `127.0.0.1:${link.localPort}`;
          const state = parseState(devices.stdout, id);
          if (isGoodState(state)) { clearBackoff(link.target, link.serial); continue; }
          if (isBackedOff(link.target, link.serial)) {
            if (state !== null) await disconnectId(id);
            continue;
          }
          if (!(await deps.portOpen(link.localPort))) {
            deps.startTunnel(tunnelArgs(link));
            let open = false;
            for (let i = 0; i < 10; i++) {
              if (await deps.portOpen(link.localPort)) {
                open = true;
                break;
              }
              if (i < 9) await deps.delay(300);
            }
            if (!open) { await disconnectId(id); noteFailure(link.target, link.serial); continue; }
          }
          // A USB re-enumeration on the server drops adb's forward, so the tunnel alone leads nowhere.
          if (link.forwarded) {
            try {
              await remote(link.target, undefined, ['reconnect', 'offline']);
              const prop = await remote(link.target, link.serial, ['shell', 'getprop', 'service.adb.tcp.port']);
              const port = Number(prop.stdout.trim());
              if (prop.code === 0 && port > 0) {
                await remote(link.target, link.serial, ['forward', `tcp:${link.remotePort}`, `tcp:${port}`]);
              }
            } catch {}
          }
          try {
            if (state !== null) await deps.adb(['disconnect', id]);
            await deps.adb(['connect', id]);
            await deps.delay(700);
            // adb connect exits 0 and says "connected" for a phone that stays offline; only its state counts.
            const finalState = parseState((await deps.adb(['devices'])).stdout, id);
            if (finalState !== 'device') {
              if (!isGoodState(finalState)) await disconnectId(id);
              noteFailure(link.target, link.serial); continue;
            }
            restored = true;
            clearBackoff(link.target, link.serial);
          } catch { await disconnectId(id); noteFailure(link.target, link.serial); }
        }
        return restored;
      } finally {
        restoreInFlight = null;
      }
    })();
    restoreInFlight = p;
    return p;
  };

  const dropDead = async (): Promise<number> => {
    const saved = await loadSaved();
    if (saved.links.length === 0) return 0;
    let devices: CmdResult;
    try { devices = await deps.adb(['devices']); } catch { return 0; }
    let dropped = 0;
    const nextDead = new Set<string>();
    for (const link of saved.links) {
      const k = linkKey(link.target, link.serial);
      const state = parseState(devices.stdout, `127.0.0.1:${link.localPort}`);
      if (state === null || isGoodState(state)) continue;
      if (deadSeen.has(k)) {
        await disconnectId(`127.0.0.1:${link.localPort}`);
        noteFailure(link.target, link.serial);
        dropped++;
      } else {
        nextDead.add(k);
      }
    }
    deadSeen.clear();
    for (const k of nextDead) deadSeen.add(k);
    return dropped;
  };

  return { list, add, remove, scan, connect, disconnect, restore, restorePending, dropDead };
}
