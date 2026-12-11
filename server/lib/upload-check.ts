import { inspectZipSafety } from '../generated/pack-protocol.mjs';

/**
 * Low-CPU upload check for the Workers Free plan (10 ms CPU per request).
 *
 * Full validation (JSZip + CRC of every entry + semantic fingerprint) costs 20–50 ms per
 * upload, so the fast path only:
 * - checks the central directory against the canonical ZIP limits (no decompression),
 * - inflates manifest.json and questions.json with the runtime's native decompressor and
 *   verifies their CRC-32, to read packId, title and the question count.
 * The semantic fingerprint is the one the client sends. Every client verifies SHA-256,
 * the full ZIP and the fingerprint again before applying a downloaded pack, so a broken
 * upload cannot reach another device's library.
 */
export interface QuickPack {
  packId: string;
  title: string;
  questions: number;
}

const CENTRAL_FILE_SIGNATURE = 0x02014b50;
const LOCAL_FILE_SIGNATURE = 0x04034b50;
const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

interface Entry {
  method: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}
function centralEntries(buffer: ArrayBuffer): Map<string, Entry> {
  const view = new DataView(buffer);
  let eocd = -1;
  for (let o = buffer.byteLength - 22; o >= Math.max(0, buffer.byteLength - 0xffff - 22); o--)
    if (view.getUint32(o, true) === 0x06054b50) {
      eocd = o;
      break;
    }
  const entries = new Map<string, Entry>();
  if (eocd < 0) return entries;
  const total = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder();
  for (let i = 0; i < total; i++) {
    if (offset + 46 > buffer.byteLength || view.getUint32(offset, true) !== CENTRAL_FILE_SIGNATURE) break;
    const nameLength = view.getUint16(offset + 28, true);
    const name = decoder.decode(new Uint8Array(buffer, offset + 46, nameLength)).replace(/\\/g, '/');
    entries.set(name, {
      method: view.getUint16(offset + 10, true),
      crc: view.getUint32(offset + 16, true),
      compressedSize: view.getUint32(offset + 20, true),
      uncompressedSize: view.getUint32(offset + 24, true),
      localOffset: view.getUint32(offset + 42, true)
    });
    offset += 46 + nameLength + view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
  }
  return entries;
}
async function readEntry(buffer: ArrayBuffer, entry: Entry): Promise<Uint8Array | null> {
  const view = new DataView(buffer);
  const at = entry.localOffset;
  if (at + 30 > buffer.byteLength || view.getUint32(at, true) !== LOCAL_FILE_SIGNATURE) return null;
  const start = at + 30 + view.getUint16(at + 26, true) + view.getUint16(at + 28, true);
  if (start + entry.compressedSize > buffer.byteLength) return null;
  const raw = new Uint8Array(buffer, start, entry.compressedSize);
  let bytes: Uint8Array;
  if (entry.method === 0) bytes = raw;
  else if (entry.method === 8) {
    try {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    } catch {
      return null;
    }
  } else return null;
  if (bytes.byteLength !== entry.uncompressedSize || crc32(bytes) !== entry.crc) return null;
  return bytes;
}
async function readJson(buffer: ArrayBuffer, entries: Map<string, Entry>, name: string): Promise<unknown> {
  const entry = entries.get(name);
  const bytes = entry && (await readEntry(buffer, entry));
  if (!bytes) return undefined;
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

export async function quickInspectPack(buffer: ArrayBuffer): Promise<QuickPack | null> {
  if (inspectZipSafety(buffer).issues.some((issue) => issue.level === 'error')) return null;
  const entries = centralEntries(buffer);
  if (!entries.has('modules.json')) return null;
  const manifest = (await readJson(buffer, entries, 'manifest.json')) as Record<string, unknown> | undefined;
  const questions = await readJson(buffer, entries, 'questions.json');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || !Array.isArray(questions)) return null;
  const packId = manifest.packId,
    title = manifest.title;
  // Same rule and the same un-normalized values as the canonical validator.
  if (typeof packId !== 'string' || !packId.trim() || typeof title !== 'string' || !title.trim()) return null;
  return { packId, title, questions: questions.length };
}
