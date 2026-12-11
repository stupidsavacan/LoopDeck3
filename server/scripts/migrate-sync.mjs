// Copies every pack and its retained history (up to 10 revisions, oldest first) from one
// Pack sync API v1 server to another, e.g. ChatGPT Sites → own Cloudflare Worker.
//
//   $env:FROM_URL='https://….chatgpt.site'; $env:TO_URL='https://loopdeck3-sync.….workers.dev'
//   (passphrases are asked for with hidden input, or FROM_PASSPHRASE / TO_PASSPHRASE)
//   node scripts/migrate-sync.mjs            # copy
//   node scripts/migrate-sync.mjs --dry-run  # list only
//   node scripts/migrate-sync.mjs --latest-only  # newest version of each pack only
//
// The target allows 60 uploads per hour per login; a larger copy waits out the limit.
//
// Safe to re-run: operation IDs are derived from (pack, revision, SHA-256), so a repeated
// upload replays the earlier result instead of adding history. Revision numbers change;
// content, fingerprints and ZIP bytes do not.
import { createHash } from 'node:crypto';

const dryRun = process.argv.includes('--dry-run'),
  latestOnly = process.argv.includes('--latest-only');
const env = (name) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Set ${name}.`);
  return value;
};
// Passphrases are asked for with hidden input when not set, so they stay off the command line.
async function secret(name, label) {
  if (process.env[name]?.trim()) return process.env[name].trim();
  if (!process.stdin.isTTY) throw new Error(`Set ${name}.`);
  process.stdout.write(label + ': ');
  return new Promise((resolve) => {
    let value = '';
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value.trim());
          return;
        }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u0008' || ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    };
    process.stdin.on('data', onData);
  });
}
const origin = (value) => {
  const url = new URL(value);
  if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1' && url.hostname !== 'localhost') throw new Error('Use an HTTPS origin.');
  return url.origin;
};
const hex = (bytes) => createHash('sha256').update(bytes).digest('hex');

class Server {
  constructor(name, base) {
    this.name = name;
    this.base = base;
  }
  async call(path, options = {}) {
    const headers = new Headers(options.headers);
    if (this.token) headers.set('Authorization', 'Bearer ' + this.token);
    for (let attempt = 0; ; attempt++) {
      const response = await fetch(this.base + '/api/v1' + path, { ...options, headers });
      if (response.status === 429 && attempt < 30) {
        const wait = Number(response.headers.get('retry-after') ?? '60');
        console.log(`  ${this.name}: rate limited, waiting ${wait}s`);
        await new Promise((r) => setTimeout(r, wait * 1000));
        continue;
      }
      if (!response.ok) {
        const body = await response.text();
        const hint = body.includes('sync_disabled') ? ' (server has SYNC_ENABLED off)' : '';
        throw new Error(`${this.name} ${options.method ?? 'GET'} ${path}: HTTP ${response.status} ${body}${hint}`);
      }
      return response;
    }
  }
  async login(passphrase) {
    const r = await this.call('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ passphrase, deviceName: 'migration' })
    });
    this.token = (await r.json()).token;
  }
  async logout() {
    if (this.token) await this.call('/auth/logout', { method: 'POST' }).catch(() => undefined);
  }
  async packs() {
    const all = [];
    let after = '';
    for (;;) {
      const page = await (await this.call('/packs' + (after ? '?after=' + encodeURIComponent(after) : ''))).json();
      all.push(...page.packs);
      if (!page.nextCursor) return all;
      after = page.nextCursor;
    }
  }
}

const from = new Server('from', origin(env('FROM_URL'))),
  to = new Server('to', origin(env('TO_URL')));
if (from.base === to.base) throw new Error('FROM_URL and TO_URL are the same server.');
try {
  await from.login(await secret('FROM_PASSPHRASE', '旧サーバー（ChatGPT Sites）の合言葉'));
  if (!dryRun) await to.login(await secret('TO_PASSPHRASE', '新サーバー（Cloudflare）の合言葉'));
  const heads = await from.packs();
  console.log(`${heads.length} packs on ${from.base}`);
  let copied = 0;
  for (const head of heads) {
    const id = encodeURIComponent(head.packId);
    const history = (await (await from.call(`/packs/${id}/revisions`)).json()).revisions.slice(0, latestOnly ? 1 : undefined).reverse();
    console.log(`- ${head.title} (${head.packId}): ${history.length} revisions`);
    if (dryRun) continue;
    for (const revision of history) {
      const bytes = new Uint8Array(await (await from.call(`/packs/${id}/revisions/${revision.revision}/download`)).arrayBuffer());
      if (bytes.byteLength !== revision.size || hex(bytes) !== revision.sha256) throw new Error(`Checksum mismatch: ${head.packId} r${revision.revision}`);
      const op = 'migrate-' + hex(`${revision.packId}\n${revision.revision}\n${revision.sha256}`).slice(0, 48);
      const result = await (
        await to.call(`/packs/${id}/revisions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/zip',
            'Idempotency-Key': op,
            'X-Content-Fingerprint': revision.contentFingerprint,
            'X-Content-SHA256': revision.sha256
          },
          body: bytes
        })
      ).json();
      if (result.contentFingerprint !== revision.contentFingerprint) throw new Error(`Fingerprint mismatch after upload: ${head.packId}`);
      copied++;
    }
  }
  if (!dryRun) {
    const copiedHeads = new Map((await to.packs()).map((h) => [h.packId, h]));
    const missing = heads.filter((h) => copiedHeads.get(h.packId)?.contentFingerprint !== h.contentFingerprint);
    if (missing.length) throw new Error('Latest version differs after copy: ' + missing.map((h) => h.packId).join(', '));
    console.log(`Done: ${copied} revisions sent; every pack's latest version matches.`);
  }
} finally {
  await from.logout();
  await to.logout();
}
