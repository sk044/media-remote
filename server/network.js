import os from 'node:os';

const VIRTUAL_IFACE_PATTERN = /^(docker|veth|br-|virbr|tun|tap|lo|tailscale)/i;

function scoreInterface(ifaceName, address) {
  let score = 0;
  if (VIRTUAL_IFACE_PATTERN.test(ifaceName)) score += 100;
  if (address.startsWith('172.17.')) score += 80;
  if (address.startsWith('192.168.')) score -= 30;
  else if (address.startsWith('10.')) score -= 20;
  else if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(address)) score -= 10;
  return score;
}

export function getLanIps(interfaces = os.networkInterfaces()) {
  const candidates = [];
  for (const [name, entries] of Object.entries(interfaces || {})) {
    for (const entry of entries || []) {
      const isIPv4 = entry.family === 'IPv4' || entry.family === 4;
      if (!isIPv4 || entry.internal) continue;
      candidates.push({
        address: entry.address,
        score: scoreInterface(name, entry.address),
      });
    }
  }
  candidates.sort((a, b) => a.score - b.score || a.address.localeCompare(b.address));
  return [...new Set(candidates.map((c) => c.address))];
}

export function isLanReachable(host, lanIps = []) {
  return host === '0.0.0.0' || host === '::' || lanIps.includes(host);
}

export function buildSuggestedOrigin({ host, port, lanIps = [] }) {
  if (lanIps.length > 0 && (host === '0.0.0.0' || host === '::' || host === '127.0.0.1' || host === 'localhost')) {
    return `http://${lanIps[0]}:${port}`;
  }
  const displayHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return `http://${displayHost}:${port}`;
}
