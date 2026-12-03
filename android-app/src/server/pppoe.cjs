const { performance } = require('node:perf_hooks');
const { runRosApiCommands, probeRosApi, closeAllRosApiSessions } = require('./ros-api.cjs');

const pppoeInterval = 3000;
const routers = new Map();

function normalizeId(item, index) {
  return String(item.id || ('r-' + (index + 1)));
}

function makeRouterEntry(item, index = 0) {
  return {
    id: normalizeId(item, index),
    name: String(item.name || 'MikroTik ' + (index + 1)).trim(),
    url: item.url,
    username: item.username,
    password: item.password,
    oltHosts: Array.isArray(item.oltHosts) ? item.oltHosts.filter(Boolean) : [],
    active: [],
    previous: new Map(),
    interfaces: [],
    ifacePrev: new Map(),
    ifaceLive: new Map(),
    ifaceMinuteAgg: new Map(),
    sampledAt: null,
    error: null,
    polling: false,
    consecutiveFailures: 0,
    nextAllowedPollAt: 0,
  };
}

function updateRouterConfigs(list) {
  closeAllRosApiSessions();
  const valid = Array.isArray(list) ? list.filter(r => r?.url && r?.username && r?.password) : [];
  const nextIds = new Set();
  valid.forEach((item, index) => {
    const id = normalizeId(item, index);
    nextIds.add(id);
    const existing = routers.get(id);
    if (existing && existing.url === item.url && existing.username === item.username && existing.password === item.password) {
      existing.name = String(item.name || existing.name).trim();
      existing.oltHosts = Array.isArray(item.oltHosts) ? item.oltHosts.filter(Boolean) : [];
    } else {
      routers.set(id, makeRouterEntry({ ...item, id }, index));
    }
  });
  for (const id of routers.keys()) {
    if (!nextIds.has(id)) routers.delete(id);
  }
}

function initRouterConfigs(list, fallbackSingle) {
  if (Array.isArray(list) && list.length > 0) {
    updateRouterConfigs(list);
    return;
  }
  if (fallbackSingle?.url && fallbackSingle?.username && fallbackSingle?.password) {
    updateRouterConfigs([{ id: 'default', name: 'MikroTik Utama', ...fallbackSingle }]);
    return;
  }
  if (process.env.PPPOE_URL && process.env.PPPOE_USER && process.env.PPPOE_PASSWORD) {
    updateRouterConfigs([{
      id: 'env',
      name: 'MikroTik Utama',
      url: process.env.PPPOE_URL,
      username: process.env.PPPOE_USER,
      password: process.env.PPPOE_PASSWORD,
    }]);
    return;
  }
  routers.clear();
}

function initRouterConfig(config) {
  initRouterConfigs(null, config);
}

function updateRouterConfig(config) {
  if (config && config.url && config.username && config.password) {
    updateRouterConfigs([{ id: config.id || 'default', name: config.name || 'MikroTik Utama', ...config }]);
  } else {
    updateRouterConfigs([]);
  }
}

function getRouterConfigs() {
  return Array.from(routers.values()).map(r => ({
    id: r.id,
    name: r.name,
    url: r.url,
    username: r.username,
    oltHosts: r.oltHosts,
    configured: true,
    activeSessions: r.active.length,
    sampledAt: r.sampledAt,
    error: r.error,
    available: Boolean(r.sampledAt && !r.error && Date.now() - Date.parse(r.sampledAt) <= 45000),
  }));
}

function getRouterConfig() {
  const first = routers.values().next().value;
  if (!first) {
    return { url: '', username: '', configured: false, activeSessions: 0, sampledAt: null, error: null };
  }
  return {
    url: first.url,
    username: first.username,
    configured: true,
    activeSessions: first.active.length,
    sampledAt: first.sampledAt,
    error: first.error,
  };
}

function macKey(value) {
  const key = String(value ?? '').replace(/[:-]/g, '').toUpperCase();
  return /^[0-9A-F]{12}$/.test(key) && key !== '000000000000' && key !== 'FFFFFFFFFFFF'
    ? key : null;
}

function group(items, keyFor) {
  const groups = new Map();
  for (const item of items) {
    const key = keyFor(item);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

async function request(entry, path, body) {
  const url = new URL('/rest/' + path, entry.url);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('URL RouterOS tidak valid.');
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Authorization: 'Basic ' + Buffer.from(entry.username + ':' + entry.password).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: body && JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(6000),
  });
  if (!response.ok) throw new Error('RouterOS HTTP ' + response.status);
  const records = await response.json();
  if (!Array.isArray(records)) throw new Error('Respons RouterOS bukan daftar.');
  return records;
}

function readCounter(value) {
  return /^\d+$/.test(value ?? '') ? BigInt(value) : null;
}

function rate(bytes, before, elapsed) {
  if (bytes === null || before == null || bytes < before || elapsed <= 0 || elapsed > 20) return null;
  return Number(bytes - before) * 8 / elapsed;
}

async function fetchRouterData(entry) {
  const parsed = new URL(entry.url);
  if (parsed.protocol === 'api:') {
    const host = parsed.hostname;
    const port = Number(parsed.port) || 8728;
    return runRosApiCommands(host, port, entry.username, entry.password, [
      ['/ppp/active/print', '=.proplist=.id,name,address,service,caller-id,session-id,uptime'],
      ['/interface/pppoe-server/print', '=.proplist=.id,name,user,running'],
      ['/interface/print', '=stats=', '=.proplist=.id,name,type,running,disabled,comment,rx-byte,tx-byte'],
    ], 6000);
  }
  return Promise.all([
    request(entry, 'ppp/active?.proplist=.id,name,address,service,caller-id,session-id,uptime'),
    request(entry, 'interface/pppoe-server?.proplist=.id,name,user,running'),
    request(entry, 'interface/print', {
      stats: '',
      '.proplist': '.id,name,type,running,disabled,comment,rx-byte,tx-byte',
    }),
  ]);
}

async function pollSingleRouter(entry, force = false) {
  if (entry.polling) return;
  if (!force && entry.nextAllowedPollAt && Date.now() < entry.nextAllowedPollAt) return;
  entry.polling = true;
  try {
    const [sessions, interfaces, stats] = await fetchRouterData(entry);
    const now = performance.now();
    const wallNow = Date.now();
    const sampledIso = new Date(wallNow).toISOString();
    const bindings = group(interfaces.filter(row => row.running === 'true' || row.running === true), row => row.user);
    const pppStats = stats.filter(row => !row.type || row.type === 'pppoe-in');
    const counters = new Map(pppStats.map(row => [row.name, row]));
    const currentSessions = sessions.filter(row => row.service === 'pppoe');
    const byUser = group(currentSessions, row => row.name);
    const next = new Map();
    entry.active = currentSessions.map(row => {
      const links = bindings.get(row.name);
      const link = links?.length === 1 && byUser.get(row.name)?.length === 1 ? links[0] : null;
      const counter = link && counters.get(link.name);
      const tx = readCounter(counter?.['tx-byte']);
      const rx = readCounter(counter?.['rx-byte']);
      const id = row['session-id'] && row['.id'] && link?.['.id']
        ? JSON.stringify([row['session-id'], row['.id'], link['.id'], row.name, row['caller-id']]) : null;
      const prior = entry.previous.get(id);
      if (id && counter) next.set(id, { tx, rx, now });
      return {
        mac: macKey(row['caller-id']),
        username: row.name,
        address: row.address,
        uptime: row.uptime,
        txGB: tx === null ? null : Number(tx) / 1e9,
        rxGB: rx === null ? null : Number(rx) / 1e9,
        txBps: rate(tx, prior?.tx, (now - prior?.now) / 1000),
        rxBps: rate(rx, prior?.rx, (now - prior?.now) / 1000),
        routerId: entry.id,
        routerName: entry.name,
        oltHosts: entry.oltHosts,
      };
    });
    entry.previous = next;

    const nextIfacePrev = new Map();
    const ifaceRows = stats.filter(row => row.name && row.type && !['pppoe-in', 'loopback'].includes(row.type));
    const seenIfaces = new Set();
    entry.interfaces = ifaceRows.map(row => {
      const ifaceName = String(row.name);
      seenIfaces.add(ifaceName);
      const rx = readCounter(row['rx-byte']);
      const tx = readCounter(row['tx-byte']);
      const prior = entry.ifacePrev.get(ifaceName);
      const elapsed = prior ? (now - prior.now) / 1000 : 0;
      const rxBps = prior ? rate(rx, prior.rx, elapsed) : null;
      const txBps = prior ? rate(tx, prior.tx, elapsed) : null;
      if (rx !== null || tx !== null) {
        nextIfacePrev.set(ifaceName, { rx, tx, now });
      }
      if (rxBps != null || txBps != null) {
        let ring = entry.ifaceLive.get(ifaceName);
        if (!ring) {
          ring = [];
          entry.ifaceLive.set(ifaceName, ring);
        }
        ring.push({ at: wallNow, rx: rxBps, tx: txBps });
        if (ring.length > 60) ring.splice(0, ring.length - 60);

        let agg = entry.ifaceMinuteAgg.get(ifaceName);
        if (!agg) {
          agg = { rxSum: 0, txSum: 0, rxCount: 0, txCount: 0 };
          entry.ifaceMinuteAgg.set(ifaceName, agg);
        }
        if (Number.isFinite(rxBps)) { agg.rxSum += rxBps; agg.rxCount += 1; }
        if (Number.isFinite(txBps)) { agg.txSum += txBps; agg.txCount += 1; }
      }
      return {
        routerId: entry.id,
        routerName: entry.name,
        name: ifaceName,
        type: String(row.type),
        running: row.running === 'true' || row.running === true,
        disabled: row.disabled === 'true' || row.disabled === true,
        comment: row.comment ? String(row.comment) : null,
        rxBps,
        txBps,
        rxGB: rx === null ? null : Number(rx) / 1e9,
        txGB: tx === null ? null : Number(tx) / 1e9,
        sampledAt: sampledIso,
      };
    });
    entry.ifacePrev = nextIfacePrev;
    for (const k of entry.ifaceLive.keys()) {
      if (!seenIfaces.has(k)) entry.ifaceLive.delete(k);
    }
    entry.sampledAt = sampledIso;
    entry.error = null;
    entry.consecutiveFailures = 0;
    entry.nextAllowedPollAt = 0;
  } catch (failure) {
    entry.previous.clear();
    entry.ifacePrev.clear();
    entry.error = failure.message;
    entry.consecutiveFailures = (entry.consecutiveFailures || 0) + 1;
    // Smart backoff for unreachable off-site routers (10s..60s)
    entry.nextAllowedPollAt = Date.now() + Math.min(10000 * entry.consecutiveFailures, 60000);
  } finally {
    entry.polling = false;
  }
}

async function pollPppoe(force = false) {
  if (!routers.size) return;
  await Promise.allSettled(Array.from(routers.values(), r => pollSingleRouter(r, force)));
}

async function probeRouter(timeoutMs = 2000) {
  if (!routers.size) return false;
  const results = await Promise.all(Array.from(routers.values(), async (entry) => {
    try {
      const url = new URL(entry.url);
      if (url.protocol === 'api:') {
        return await probeRosApi(url.hostname, Number(url.port) || 8728, entry.username, entry.password, timeoutMs);
      }
      if (!['http:', 'https:'].includes(url.protocol)) return false;
      const target = new URL('/rest/system/identity', url);
      const res = await fetch(target, {
        method: 'GET',
        headers: {
          Authorization: 'Basic ' + Buffer.from((entry.username ?? '') + ':' + (entry.password ?? '')).toString('base64'),
        },
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      return res.ok || res.status === 401;
    } catch {
      return false;
    }
  }));
  return results.some(Boolean);
}

function normalizeLabel(value) {
  return String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function disambiguateByName(rowName, sessions) {
  const target = normalizeLabel(rowName);
  if (target.length < 3) return null;
  const matched = sessions.filter(s => {
    const user = normalizeLabel(s.username);
    return user.length >= 3 && (user === target || user.includes(target) || target.includes(user));
  });
  return matched.length === 1 ? matched[0] : null;
}

function macDistance(a, b) {
  if (!a || !b || a.length !== 12 || b.length !== 12) return null;
  if (a.slice(0, 6) !== b.slice(0, 6)) return null;
  const diff = BigInt('0x' + a) - BigInt('0x' + b);
  return diff < 0n ? -diff : diff;
}

function buildMatcher(inventory, sessions) {
  const activeInventory = inventory.filter(r => r.status !== 'Offline' && macKey(r.mac));
  const exactSessions = group(sessions, s => s.mac);
  const exactClaimedMacs = new Set();
  for (const row of activeInventory) {
    const full = macKey(row.mac);
    if (full && exactSessions.has(full)) exactClaimedMacs.add(full);
  }

  // Tier 2: 11-char MAC prefix (only the final hex digit differs, e.g. PON MAC :38 vs PPPoE WAN MAC :3A)
  const rem1Sessions = sessions.filter(s => s.mac && !exactClaimedMacs.has(s.mac));
  const rem1Inv = activeInventory.filter(r => !exactClaimedMacs.has(macKey(r.mac)));
  const p11Sessions = group(rem1Sessions, s => s.mac.slice(0, 11));
  const p11Inv = group(rem1Inv, r => macKey(r.mac).slice(0, 11));
  const p11ClaimedSessionMacs = new Set();
  const p11ClaimedInvMacs = new Set();
  const p11DirectMatch = new Map();
  const p11NamedMatch = new Map();

  for (const [p11, cands] of p11Sessions) {
    const peers = p11Inv.get(p11) ?? [];
    if (cands.length === 1 && peers.length === 1) {
      p11ClaimedSessionMacs.add(cands[0].mac);
      p11ClaimedInvMacs.add(macKey(peers[0].mac));
      p11DirectMatch.set(macKey(peers[0].mac), cands[0]);
      continue;
    }
    if (peers.length >= 1) {
      for (const peer of peers) {
        const byName = disambiguateByName(peer.name, cands);
        if (byName && !p11ClaimedSessionMacs.has(byName.mac)) {
          p11ClaimedSessionMacs.add(byName.mac);
          p11ClaimedInvMacs.add(macKey(peer.mac));
          p11NamedMatch.set((peer.name || '') + '\0' + macKey(peer.mac), byName);
        }
      }
    }
  }

  // Tier 3: Residual 10-char MAC prefix (same OUI+device block, larger last-byte offset e.g. GGCL :12 vs :FB)
  const rem2Sessions = rem1Sessions.filter(s => !p11ClaimedSessionMacs.has(s.mac));
  const rem2Inv = rem1Inv.filter(r => !p11ClaimedInvMacs.has(macKey(r.mac)));
  const p10Sessions = group(rem2Sessions, s => s.mac.slice(0, 10));
  const p10Inv = group(rem2Inv, r => macKey(r.mac).slice(0, 10));
  const p10ClaimedSessionMacs = new Set();
  const p10ClaimedInvMacs = new Set();
  const p10DirectMatch = new Map();
  const p10NamedMatch = new Map();

  for (const [p10, cands] of p10Sessions) {
    const peers = p10Inv.get(p10) ?? [];
    if (cands.length === 1 && peers.length === 1) {
      p10ClaimedSessionMacs.add(cands[0].mac);
      p10ClaimedInvMacs.add(macKey(peers[0].mac));
      p10DirectMatch.set(macKey(peers[0].mac), cands[0]);
      continue;
    }
    if (peers.length >= 1) {
      for (const peer of peers) {
        const byName = disambiguateByName(peer.name, cands);
        if (byName && !p10ClaimedSessionMacs.has(byName.mac)) {
          p10ClaimedSessionMacs.add(byName.mac);
          p10ClaimedInvMacs.add(macKey(peer.mac));
          p10NamedMatch.set((peer.name || '') + '\0' + macKey(peer.mac), byName);
        }
      }
    }
  }

  // Tier 4: Cross-byte numeric MAC proximity (<= 16 addresses within same 6-char OUI, e.g. 87:FE vs 88:03)
  const rem3Sessions = rem2Sessions.filter(s => !p10ClaimedSessionMacs.has(s.mac));
  const rem3Inv = rem2Inv.filter(r => !p10ClaimedInvMacs.has(macKey(r.mac)));

  return function matchRow(row) {
    const full = macKey(row.mac);
    if (!full || row.status === 'Offline') return { state: 'unmatched' };

    const exact = exactSessions.get(full);
    if (exact?.length) {
      if (exact.length === 1) return { ...exact[0], state: 'exact' };
      const byName = disambiguateByName(row.name, exact);
      return byName ? { ...byName, state: 'exact' } : { state: 'ambiguous' };
    }

    const direct11 = p11DirectMatch.get(full);
    if (direct11) return { ...direct11, state: 'prefix' };
    const named11 = p11NamedMatch.get((row.name || '') + '\0' + full);
    if (named11) return { ...named11, state: 'prefix' };

    const p11 = full.slice(0, 11);
    const p11Cands = (p11Sessions.get(p11) ?? []).filter(s => !p11ClaimedSessionMacs.has(s.mac));
    if (p11Cands.length) {
      const p11Peers = (p11Inv.get(p11) ?? []).filter(r => !p11ClaimedInvMacs.has(macKey(r.mac)));
      if (p11Cands.length === 1 && p11Peers.length <= 1) {
        return { ...p11Cands[0], state: 'prefix' };
      }
      const byName = disambiguateByName(row.name, p11Cands);
      return byName ? { ...byName, state: 'prefix' } : { state: 'ambiguous' };
    }

    const direct10 = p10DirectMatch.get(full);
    if (direct10) return { ...direct10, state: 'prefix' };
    const named10 = p10NamedMatch.get((row.name || '') + '\0' + full);
    if (named10) return { ...named10, state: 'prefix' };

    const p10 = full.slice(0, 10);
    const p10Cands = (p10Sessions.get(p10) ?? []).filter(s => !p10ClaimedSessionMacs.has(s.mac));
    if (p10Cands.length) {
      const p10Peers = (p10Inv.get(p10) ?? []).filter(r => !p10ClaimedInvMacs.has(macKey(r.mac)));
      if (p10Cands.length === 1 && p10Peers.length <= 1) {
        return { ...p10Cands[0], state: 'prefix' };
      }
      const byName = disambiguateByName(row.name, p10Cands);
      return byName ? { ...byName, state: 'prefix' } : { state: 'ambiguous' };
    }

    const nearSessions = rem3Sessions.filter(s => {
      const d = macDistance(full, s.mac);
      return d !== null && d <= 16n;
    });
    if (!nearSessions.length) return { state: 'unmatched' };
    if (nearSessions.length === 1) {
      const nearPeers = rem3Inv.filter(r => {
        const d = macDistance(macKey(r.mac), nearSessions[0].mac);
        return d !== null && d <= 16n;
      });
      if (nearPeers.length <= 1) return { ...nearSessions[0], state: 'prefix' };
    }
    const byNearName = disambiguateByName(row.name, nearSessions);
    if (byNearName) return { ...byNearName, state: 'prefix' };
    return { state: 'ambiguous' };
  };
}

function pppoeView(devices, override = null) {
  const routerList = Array.from(routers.values());
  const isConfigured = override?.configured ?? routerList.length > 0;
  const now = Date.now();
  const availableRouters = routerList.filter(r => r.sampledAt && !r.error && now - Date.parse(r.sampledAt) <= 45000);
  const isAvailable = override?.available ?? (isConfigured && availableRouters.length > 0);
  const activeList = override?.active ?? (isAvailable ? availableRouters.flatMap(r => r.active) : []);
  const latestSample = availableRouters.map(r => r.sampledAt).sort().at(-1) ?? null;
  const allErrors = routerList.filter(r => r.error).map(r => r.name + ': ' + r.error);
  const statusError = isAvailable || !allErrors.length ? null : allErrors.join(' | ');
  const inventoryReady = devices.some(device => device.rows.some(row => row.mac));
  const routerSummaries = routerList.map(r => ({
    id: r.id,
    name: r.name,
    activeSessions: r.active.length,
    available: Boolean(r.sampledAt && !r.error && now - Date.parse(r.sampledAt) <= 45000),
    error: r.error,
  }));

  const matchersByHost = new Map();
  function getMatcher(deviceHost) {
    const key = deviceHost || '__all__';
    if (matchersByHost.has(key)) return matchersByHost.get(key);
    const scopedSessions = !isAvailable ? [] : activeList.filter(s =>
      !Array.isArray(s.oltHosts) || !s.oltHosts.length || !deviceHost || s.oltHosts.includes(deviceHost)
    );
    const sharedHosts = new Set();
    for (const s of scopedSessions) {
      if (Array.isArray(s.oltHosts)) {
        for (const h of s.oltHosts) sharedHosts.add(h);
      }
    }
    const scopedInventory = sharedHosts.size > 0
      ? devices.filter(d => sharedHosts.has(d.host)).flatMap(d => d.rows)
      : devices.flatMap(d => d.rows);
    const matcher = buildMatcher(scopedInventory, scopedSessions);
    matchersByHost.set(key, matcher);
    return matcher;
  }

  return {
    status: {
      configured: isConfigured,
      sampledAt: latestSample,
      available: Boolean(isAvailable),
      error: statusError,
      inventoryReady,
      intervalMs: pppoeInterval,
      routers: routerSummaries,
    },
    match(row, deviceHost = null) {
      if (!isAvailable || !inventoryReady) return { state: 'unavailable' };
      return getMatcher(deviceHost)(row);
    },
  };
}

function interfaceView() {
  const now = Date.now();
  const list = Array.from(routers.values());
  const availableRouters = list.filter(r => r.sampledAt && !r.error && now - Date.parse(r.sampledAt) <= 45000);
  const latestSample = availableRouters.map(r => r.sampledAt).sort().at(-1) ?? null;
  return {
    sampledAt: latestSample,
    routers: list.map(r => ({
      id: r.id,
      name: r.name,
      url: r.url,
      sampledAt: r.sampledAt,
      error: r.error,
      available: Boolean(r.sampledAt && !r.error && now - Date.parse(r.sampledAt) <= 45000),
      interfaces: r.interfaces || [],
    })),
  };
}

function interfaceLiveHistory(routerId, ifaceName) {
  const entry = routers.get(String(routerId || ''));
  if (!entry) return [];
  return [...(entry.ifaceLive.get(String(ifaceName || '')) || [])];
}

function consumeInterfaceMinuteSamples() {
  const rows = [];
  for (const entry of routers.values()) {
    for (const [iface, agg] of entry.ifaceMinuteAgg) {
      const rx = agg.rxCount > 0 ? agg.rxSum / agg.rxCount : null;
      const tx = agg.txCount > 0 ? agg.txSum / agg.txCount : null;
      if (rx != null || tx != null) {
        rows.push({ routerId: entry.id, iface, rx, tx });
      }
    }
    entry.ifaceMinuteAgg.clear();
  }
  return rows;
}

module.exports = {
  pppoeInterval,
  initRouterConfig,
  updateRouterConfig,
  getRouterConfig,
  initRouterConfigs,
  updateRouterConfigs,
  getRouterConfigs,
  probeRouter,
  pollPppoe,
  pppoeView,
  interfaceView,
  interfaceLiveHistory,
  consumeInterfaceMinuteSamples,
  closeRouters: () => closeAllRosApiSessions(),
};
