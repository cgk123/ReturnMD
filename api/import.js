const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const { BlockList, isIP } = require('node:net');

const maxBytes = 2 * 1024 * 1024;
const privateIPv4 = new BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 3]
]) privateIPv4.addSubnet(address, prefix, 'ipv4');

const globalIPv6 = new BlockList();
globalIPv6.addSubnet('2000::', 3, 'ipv6');
const specialIPv6 = new BlockList();
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  specialIPv6.addSubnet(address, prefix, 'ipv6');
}

class ImportError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function isPublic({ address, family }) {
  if (family === 4) return !privateIPv4.check(address, 'ipv4');
  return family === 6 && globalIPv6.check(address, 'ipv6') && !specialIPv6.check(address, 'ipv6');
}

async function getPage(url, signal, remainingRedirects = 4) {
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port) {
    throw new ImportError(400, 'invalid_url');
  }
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  const family = isIP(hostname);
  if (!family && (!hostname.includes('.') || /\.(localhost|local|internal)\.?$/i.test(hostname))) {
    throw new ImportError(400, 'invalid_url');
  }
  const addresses = family ? [{ address: hostname, family }] : await dns.lookup(hostname, { all: true });
  signal.throwIfAborted();
  if (!addresses.length || !addresses.every(isPublic)) throw new ImportError(400, 'invalid_url');
  const target = addresses.find((address) => address.family === 4) || addresses[0];
  const transport = url.protocol === 'https:' ? https : http;
  // Connect to the validated address while retaining the original HTTP host and TLS identity.
  const upstream = await new Promise((resolve, reject) => {
    transport.get(url, {
      signal,
      agent: false,
      autoSelectFamily: false,
      lookup: (_hostname, _options, callback) => callback(null, target.address, target.family),
      headers: { Accept: 'text/html, application/xhtml+xml', 'Accept-Encoding': 'identity', 'User-Agent': 'ReturnMD/1.0' }
    }, resolve).on('error', reject);
  });

  try {
    const status = upstream.statusCode;
    if ([301, 302, 303, 307, 308].includes(status) && upstream.headers.location) {
      if (!remainingRedirects) throw new ImportError(502, 'upstream');
      upstream.destroy();
      return await getPage(new URL(upstream.headers.location, url), signal, remainingRedirects - 1);
    }
    if (status < 200 || status >= 300) throw new ImportError(502, 'upstream');
    const type = upstream.headers['content-type'] || '';
    if (!/^(text\/html|application\/xhtml\+xml)(?:\s*;|$)/i.test(type)) {
      throw new ImportError(415, 'not_html');
    }
    const encoding = upstream.headers['content-encoding'];
    if (encoding && encoding.toLowerCase() !== 'identity') throw new ImportError(502, 'upstream');
    if (Number(upstream.headers['content-length']) > maxBytes) throw new ImportError(413, 'too_large');

    const chunks = [];
    let bytes = 0;
    for await (const chunk of upstream) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new ImportError(413, 'too_large');
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);
    const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ||
      /<meta\b[^>]*\bcharset\s*=\s*["']?([\w-]+)/i.exec(buffer.toString('latin1', 0, 1024))?.[1] || 'utf-8';
    let decoder;
    try { decoder = new TextDecoder(charset); } catch { decoder = new TextDecoder(); }
    const html = decoder.decode(buffer);
    if (Buffer.byteLength(html) > maxBytes) throw new ImportError(413, 'too_large');
    return { html, url: url.href };
  } finally {
    upstream.destroy();
  }
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method' });
  }
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
    return res.status(415).json({ error: 'invalid_url' });
  }
  let url;
  try {
    const input = req.body?.url;
    if (typeof input !== 'string' || input.length > 4096) throw new Error();
    url = new URL(input);
    url.hash = '';
  } catch {
    return res.status(400).json({ error: 'invalid_url' });
  }
  const signal = AbortSignal.timeout(10000);
  try {
    const page = await getPage(url, signal);
    res.setHeader('X-ReturnMD-URL', page.url);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    return res.status(200).end(page.html);
  } catch (error) {
    if (signal.aborted) return res.status(504).json({ error: 'timeout' });
    if (error instanceof ImportError) return res.status(error.status).json({ error: error.message });
    return res.status(502).json({ error: 'upstream' });
  }
};
