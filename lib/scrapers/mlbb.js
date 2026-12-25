// Mobile Legends stalk via protokol game resmi Moonton (guest login TCP +
// SDP/zstd), diadaptasi dari gist ayashiiiyo/5baa5b5afa40b3fa9465fe0a80a935d2.
// Tanpa akun/JWT/pihak ketiga. Guest login tidak boleh paralel: mlbbStalk
// mengantre lewat mutex global. Output disanitasi allowlist (tanpa tags/raw).
import net from 'node:net'
import zlib from 'node:zlib'

const MAX_FRAME_BYTES = 4 * 1024 * 1024
const MAX_BUFFER_BYTES = 8 * 1024 * 1024
const MAX_SDP_NODES = 100_000
const MAX_SDP_DEPTH = 32
const MAX_SDP_ITEMS = 10_000
const DEFAULT_TIMEOUT_MS = 20_000
const DEFAULT_QUEUE_TIMEOUT_MS = 30_000
const MAX_QUEUE = 5

const RANK_GROUPS = [
  { name: 'Warrior', start: 1, end: 10, divisions: 3 },
  { name: 'Elite', start: 11, end: 25, divisions: 3 },
  { name: 'Master', start: 26, end: 45, divisions: 4 },
  { name: 'Grandmaster', start: 46, end: 75, divisions: 5 },
  { name: 'Epic', start: 76, end: 105, divisions: 5 },
  { name: 'Legend', start: 106, end: 135, divisions: 5 },
  { name: 'Mythic', start: 136, end: 160, divisions: 0 },
  { name: 'Mythical Honor', start: 161, end: 185, divisions: 0 },
  { name: 'Mythical Glory', start: 186, end: 235, divisions: 0 },
  { name: 'Glorious Mythic', start: 236, end: 9999, divisions: 0 },
];
const DIVISIONS = { 3: ['III', 'II', 'I'], 4: ['IV', 'III', 'II', 'I'], 5: ['V', 'IV', 'III', 'II', 'I'] };

export const mlbbRankOf = value => {
  const level = Number(value);
  if (!Number.isFinite(level) || level <= 0) return null;
  const group = RANK_GROUPS.find((item) => level >= item.start && level <= item.end);
  if (!group) return { level, name: 'Unranked', division: null, fullName: 'Unranked' };
  if (!group.divisions) return { level, name: group.name, division: null, fullName: group.name };
  const span = (group.end - group.start + 1) / group.divisions;
  const index = Math.min(group.divisions - 1, Math.floor((level - group.start) / span));
  const division = DIVISIONS[group.divisions][index];
  return { level, name: group.name, division, fullName: `${group.name} ${division}` };
};

export class MlbbError extends Error {
   constructor(message, details = {}) {
      super(message, details.cause ? { cause: details.cause } : undefined)
      this.name = 'MlbbError'
      this.code = details.code || 'MLBB_UNAVAILABLE'
      this.status = details.status
   }
}
const fail = (code, message, details = {}) => new MlbbError(message, { ...details, code })

const asNumber = (value, label) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) throw fail('MLBB_BAD_TARGET', `${label} harus angka positif.`);
  return number;
};

export const parseMlbbTarget = (value, zoneId) => {
  if (value && typeof value === 'object') {
    return { roleId: asNumber(value.roleId, 'roleId'), zoneId: asNumber(value.zoneId, 'zoneId') };
  }
  if (zoneId !== undefined && zoneId !== null) {
    return { roleId: asNumber(value, 'roleId'), zoneId: asNumber(zoneId, 'zoneId') };
  }
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{3,})\s*(?:[\(\[]\s*(\d{2,})\s*[\)\]]|[,/|:\-\s]\s*(\d{2,}))$/);
  if (!match) throw fail('MLBB_BAD_TARGET', 'Format target harus "12345678 (1234)" atau dua angka roleId zoneId.');
  return { roleId: asNumber(match[1], 'roleId'), zoneId: asNumber(match[2] ?? match[3], 'zoneId') };
};

const GAME_VERSION = '2.2.23.1235.1';
const GAME_AUTH_HOST = 'login.ml.youngjoygame.com';
const GAME_AUTH_PORT = 30021;
const GAME_OP_AUTH = 0x70000101;
const GAME_OP_AUTH_SC = 0x70000201;
const GAME_OP_UPGRADE = 0x70000501;
const GAME_OP_UPGRADE_SC = 0x70000601;
const GAME_OP_CONNECT = 0x7000914e;
const GAME_OP_CONNECT_SC = 0x7000924e;
const GAME_OP_ROLE = 0x7000f54e;
const GAME_OP_ROLE_SC = 0x7000f64e;
const GAME_OP_PROFILE = 0x70009f4f;
const GAME_OP_PROFILE_SC = 0x7000a04f;
const GAME_OP_STATS = 0x7000d694;
const GAME_OP_STATS_SC = 0x7000d794;
const GAME_OP_HISTORY = 0x7000d895;
const GAME_OP_HISTORY_SC = 0x7000d995;

const GAME_TEMPLATES = {
  loginInner: 'cAABAQFFrwhwQFhhbmRfY2Q5ZTQ1OWVhNzA4YTk0OGQ1YzJmNWE2Y2E4ODM4Y2ZhODM0NTZhZWI3ZTg5OTIyMTQ2ZDU1YWQtZTVkMi00MDYyLTgwZmYtOTAwMTEwZmI0YzQ1QXtncHNfYWRpZD0xNDZkNTVhZC1lNWQyLTQwNjItODBmZi05MDAxMTBmYjRjNDUmYW5kcm9pZF9pZD1hODM0NTZhZWI3ZTg5OTIyJmRldmljZV91bmlxdWVfaWQ9Y2Q5ZTQ1OWVhNzA4YTk0OGQ1YzJmNWE2Y2E4ODM4Y2ZCDTIuMi4xNi4xMjMyLjFDB2FuZF91c2FEAmVuBQJJAlVTTREyMDE5LTIuMDEuMDA1Ni4wOE6IAWdwc19hZGlkPTE0NmQ1NWFkLWU1ZDItNDA2Mi04MGZmLTkwMDExMGZiNGM0NSZhbmRyb2lkX2lkPWE4MzQ1NmFlYjdlODk5MjImaWRmYT0maWRmdj0mb3NfdmVyc2lvbj0xMyZkZXZpY2VfbmFtZT0yMTA4MTExMVJHJmlzc2ltdWxhdG9yPTBvDwFABGlkZmFAJDE0NmQ1NWFkLWU1ZDItNDA2Mi04MGZmLTkwMDExMGZiNGM0NX8QEAFBPWJ1aWxkX2JyYW5kPVJlZG1pJmJ1aWxkX2RldmljZT1tZXJsaW54JmxvZ2luc3ZpcD0mY291bnRyaWVzPTSAfxNAB2FuZHJvaWRDJDE0NmQ1NWFkLWU1ZDItNDA2Mi04MGZmLTkwMDExMGZiNGM0NUQQYTgzNDU2YWViN2U4OTkyMkUkNjA1N2QxMmYtNTM4NC0xMmEyLTNmN2YtMWU1ZmQzMTA2YWQ1RiA3OTdjNTIzM2I5MTg4NTUwNmE4M2YwMzUwM2Y4YTE5OYBPFFhhbmRfY2Q5ZTQ1OWVhNzA4YTk0OGQ1YzJmNWE2Y2E4ODM4Y2ZhODM0NTZhZWI3ZTg5OTIyMTQ2ZDU1YWQtZTVkMi00MDYyLTgwZmYtOTAwMTEwZmI0YzQ1TxUgY2Q5ZTQ1OWVhNzA4YTk0OGQ1YzJmNWE2Y2E4ODM4Y2ZPFgxhb3NwX21lcmxpbnhPFwJlbg8YZQ8ZAU8afGNIQUJBVU1CTUVRQk1JQkJKUWkyVlVvNzVMMHY4bllFYnJTeTJudWhET0RvZ0RmcG9YZ2xRRG5xNGVMUUFmZ3d4UVJDS0dJMlkyUTBZbU5sT0daaU5UTm1ZV1psT0RjMU1HUmtORGRsWTJNNE9ESmlNbUV4Wm1NeE56ZUFPGyA3Yjc2ODllOWIzZDhmMDM5ZTUwMzQ1YjZkMGVhN2NiYQ8ctgEPHQVPJCQyZWE5YWVmMi0zZGRlLTRlNWMtYTY5MS0wOTM3ZDVhY2RmY2JPJQMxODIPJlpPKiBlZTliZjhhNDE2YWYzMjJhMTJkZDlmZjllNTAzNjc0NQ8sAoCA',
  checkUpgrade: 'cADRoq6eAUFES1o5eU5mbCtlazZkNC9FemdtdExldU11eVNyUHJ0OW5XeSt5K1kwRkQzKzNrQis4VnVmUGwrbTlrcE9HSkYxN0FnPT1CDTIuMi4xNi4xMjMyLjEFgkhGB2FuZF91c2FKDjE1OC4xNDAuMTcwLjgxC9Oo/N8FDAFNAlVTDw9ZDxECTxICSURfExRAKTQ0X3Jlc291cmNlbWFuYWdlP3siZ3JvdXBfdGFnIjoiY29udHJvbCJ9QCk0MjJfY3BsdXNkb3dubG9hZD97Imdyb3VwX3RhZyI6ImNvbnRyb2wifUAhNzBfcHJvZF9tbGJicmVjX29ic2VydmVfMjAyNjAzMjU/QC03MF9wcm9kX21sYmJyZWNfYnV5X2ZpbHRlcl9zdHJhdGVneV8yMDI2MDMyNj9AMTcwX3Byb2RfbWxiYnJlY19taW5pYnV5X2ZpbHRlcl9zdHJhdGVneV8yMDI2MDMyNj9AFDYwX1NlYXNvbkhlcm9Qb29sXzI/QBNkaXNwYXRjaGVyXzg4Ml9vbGQ/QB44OF9lbnRlcl9iYXR0bGVfY29yeV8yP2NvbnRyb2xAGjg4Ml9haV9yZWNvbW1hbmRhdGlvbl9wcm8/QBc4OF9lbnRlcl9iYXR0bGVfY29yeV80P0ANMTZfbW9sYV9vbGQxP0AcMTZfcHNzX3ZlcnNpb24xX2hvdXlhbmd5YW5nP0ArMTZfYWlfcmVjb21tYW5kYXRpb25fb25seW0yX29sZHBsYXllcj90ZXN0MUASMTZfU2Vhc29uSGVyb1Bvb2w/QBwxNl9Mb3dSZXNPcmRlcl9uZXcwOTI4P3Rlc3QyQAwxNl9yZWRkb3RzMT9AFTE2X2VudGVyX2JhdHRsZV9jb3J5P0AVMTZfTG9naW5UaW1lT3B0aW1pemU/QBcxNl9Mb3dSZXNPcmRlcl9uZXcxMDIwP0AXMTZfTG93UmVzT3JkZXJfbmV3MTExMj9PFCBkZGUzN2ViNzQxNzg0YmEyYmVmYjY5NGY4YjE2NDhkNw8VtgEPFloPFwIPGAGAgA==',
  netConnect: 'cADRoq6eAUFEQi80MnVFakcrMUI0YnFFRjhiQnovRzVKNnNTODE0YzNpR2wwSHdFRWxpTWZaOUc1Mno5ZGhqUTdLT0NUR3ZpaEFnPT0CgkhEDTIuMi4xNi4xMjM1LjEGAkcOMTU4LjE0MC4xNzAuODFICTIxMTgxMjMyMkkCSURKEGUwNzQ3NDZkN2E4MjU0NTVLDTIuMi4yMy4xMjM1LjFNB2FuZF91c2FOF1hpYW9taSAyMTA4MTExMVJHLUFSTTY0Tw9YYW5kX2NkOWU0NTllYTcwOGE5NDhkNWMyZjVhNmNhODgzOGNmYTgzNDU2YWViN2U4OTkyMjE0NmQ1NWFkLWU1ZDItNDA2Mi04MGZmLTkwMDExMGZiNGM0NU8RDTIuMi4xNi4xMjMyLjFPEgBPExBhODM0NTZhZWI3ZTg5OTIyfxRAB2FuZHJvaWRBAEIAQyQxNDZkNTVhZC1lNWQyLTQwNjItODBmZi05MDAxMTBmYjRjNDVEEGE4MzQ1NmFlYjdlODk5MjJFJDYwNTdkMTJmLTUzODQtMTJhMi0zZjdmLTFlNWZkMzEwNmFkNUYgNzk3YzUyMzNiOTE4ODU1MDZhODNmMDM1MDNmOGExOTlHAEgAgA8XtwFPGABPGSQyZWE5YWVmMi0zZGRlLTRlNWMtYTY5MS0wOTM3ZDVhY2RmY2JPGgMxODOAgA==',
  roleInit: 'cABlQQdhbmRfdXNhAgJDF1hpYW9taSAyMTA4MTExMVJHLUFSTTY0RAJlbgWAiXoGnR1HAklESFhhbmRfY2Q5ZTQ1OWVhNzA4YTk0OGQ1YzJmNWE2Y2E4ODM4Y2ZhODM0NTZhZWI3ZTg5OTIyMTQ2ZDU1YWQtZTVkMi00MDYyLTgwZmYtOTAwMTEwZmI0YzQ1SQgxODcyLDg2NEoQYTgzNDU2YWViN2U4OTkyMksATABNJDE0NmQ1NWFkLWU1ZDItNDA2Mi04MGZmLTkwMDExMGZiNGM0NU8PIEFuZHJvaWQgT1MgMTM7VFEzQS4yNTAxMDYuMDAzLlMzTxARMjAxOS0yLjAxLjAwNTYuMDhPERRQVC4gRWthIE1hcyBSZXB1Ymxpa08SAE8TAA8UBA8VAg8WAU8XAE8YBDIwMTl/GUARWGlhb21pIDIxMDgxMTExUkdBEkhhcmR3YXJlCTogTVQ2NzY5WkIITWFsaS1HNTIDnR0EAYBPGlpwNWFRWTdGYzY2VngzNmxEZTlJaG1HTmxsMDdKcmpRWSszRzc0d3lwYkQvQmYzN2RiN2J5ZkR4TGI2Rzl4SW80M0VCeHliRjVRK051Z1pjbUx4SzVkcWJpNTdPGw0yLjIuMTYuMTIzNS4xTxwNMi4yLjIzLjEyMzUuMU8dEGE4MzQ1NmFlYjdlODk5MjJPHiBjZDllNDU5ZWE3MDhhOTQ4ZDVjMmY1YTZjYTg4MzhjZk8fIDc5N2M1MjMzYjkxODg1NTA2YTgzZjAzNTAzZjhhMTk5DyABfyFAB2FuZHJvaWRBAEIAQyQxNDZkNTVhZC1lNWQyLTQwNjItODBmZi05MDAxMTBmYjRjNDVEEGE4MzQ1NmFlYjdlODk5MjJFJDYwNTdkMTJmLTUzODQtMTJhMi0zZjdmLTFlNWZkMzEwNmFkNUYgNzk3YzUyMzNiOTE4ODU1MDZhODNmMDM1MDNmOGExOTlHAEgAgE8iEmNvbS5tb2JpbGUubGVnZW5kc38kgA8lAU8mIDEyNWZjMDZiOGU1YmJhZDE2YzA3ZWQ0NzAzMTczNDVkDyfKstDXBg8otwFPKgBPKyQyZWE5YWVmMi0zZGRlLTRlNWMtYTY5MS0wOTM3ZDVhY2RmY2JPLAMxODNfMQJAE1N5c3RlbV9TdXJwcmlzZUNhcmRAGFN5c3RlbV9NYWluSW50ZXJmYWNlMjAyNA8yAg8z0QVPNCBhYTZhN2UwNzA5MmM3Y2VjMmUwOTcxMjljMjQwNTliY082AA86Ak87AE88AE8+AA8/AYCA',
  battleData: 'cADRoq6eAQGCSEwAgIA=',
  history: 'cACCSAHRoq6eAYCA',
};

const SDP_INT = 0;
const SDP_NEG = 1;
const SDP_FLOAT = 2;
const SDP_DOUBLE = 3;
const SDP_STRING = 4;
const SDP_LIST = 5;
const SDP_MAP = 6;
const SDP_STRUCT = 7;
const SDP_END = 8;

const readVar = (buffer, position) => {
  let value = 0n;
  let shift = 0n;
  let index = position;
  for (;;) {
    if (index >= buffer.length) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terpotong.');
    const byte = buffer[index++];
    value |= BigInt(byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
    shift += 7n;
    if (shift > 70n) throw fail('MLBB_PROTOCOL', 'Respons server MLBB tidak valid.');
  }
  return { value, next: index };
};

const writeVar = (value) => {
  let rest = BigInt(value);
  const bytes = [];
  do {
    let byte = Number(rest & 0x7fn);
    rest >>= 7n;
    if (rest !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (rest !== 0n);
  return Buffer.from(bytes);
};

const readSdpHead = (buffer, position) => {
  const byte = buffer[position++];
  const type = byte >> 4;
  let tag = byte & 0x0f;
  if (tag === 15) {
    const extended = readVar(buffer, position);
    tag = Number(extended.value);
    position = extended.next;
  }
  return { type, tag, next: position };
};

const decodeSdpNode = (buffer, position, depth = 0, state = { nodes: 0 }) => {
  if (depth > MAX_SDP_DEPTH || ++state.nodes > MAX_SDP_NODES) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terlalu besar/kompleks.')
  if (position >= buffer.length) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terpotong.')
  const head = readSdpHead(buffer, position);
  const index = head.next;
  if (head.type === SDP_INT) {
    const value = readVar(buffer, index);
    return [{ tag: head.tag, type: SDP_INT, v: value.value }, value.next];
  }
  if (head.type === SDP_NEG) {
    const value = readVar(buffer, index);
    return [{ tag: head.tag, type: SDP_NEG, v: -value.value }, value.next];
  }
  if (head.type === SDP_FLOAT) {
    if (index + 4 > buffer.length) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terpotong.');
    return [{ tag: head.tag, type: SDP_FLOAT, v: buffer.readFloatLE(index) }, index + 4];
  }
  if (head.type === SDP_DOUBLE) {
    if (index + 8 > buffer.length) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terpotong.');
    return [{ tag: head.tag, type: SDP_DOUBLE, v: buffer.readDoubleLE(index) }, index + 8];
  }
  if (head.type === SDP_STRING) {
    const length = readVar(buffer, index);
    const size = Number(length.value);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_FRAME_BYTES || length.next + size > buffer.length) throw fail('MLBB_PROTOCOL', 'Respons server MLBB tidak valid.');
    return [{ tag: head.tag, type: SDP_STRING, raw: Buffer.from(buffer.subarray(length.next, length.next + size)) }, length.next + size];
  }
  if (head.type === SDP_LIST) {
    const count = readVar(buffer, index);
    const items = [];
    let cursor = count.next;
    if (count.value > BigInt(MAX_SDP_ITEMS)) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terlalu besar.');
    for (let i = 0n; i < count.value; i += 1n) {
      const [node, next] = decodeSdpNode(buffer, cursor, depth + 1, state);
      items.push(node);
      cursor = next;
    }
    return [{ tag: head.tag, type: SDP_LIST, items }, cursor];
  }
  if (head.type === SDP_MAP) {
    const count = readVar(buffer, index);
    const entries = [];
    let cursor = count.next;
    if (count.value > BigInt(MAX_SDP_ITEMS)) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terlalu besar.');
    for (let i = 0n; i < count.value; i += 1n) {
      const [key, keyNext] = decodeSdpNode(buffer, cursor, depth + 1, state);
      const [value, valueNext] = decodeSdpNode(buffer, keyNext, depth + 1, state);
      entries.push([key, value]);
      cursor = valueNext;
    }
    return [{ tag: head.tag, type: SDP_MAP, entries }, cursor];
  }
  if (head.type === SDP_STRUCT) {
    const fields = [];
    let cursor = index;
    for (;;) {
      if (cursor >= buffer.length) throw fail('MLBB_PROTOCOL', 'Respons server MLBB tidak valid.');
      if (buffer[cursor] >> 4 === SDP_END) {
        const closing = readSdpHead(buffer, cursor);
        cursor = closing.next;
        break;
      }
      const [node, next] = decodeSdpNode(buffer, cursor, depth + 1, state);
      fields.push(node);
      cursor = next;
    }
    return [{ tag: head.tag, type: SDP_STRUCT, fields }, cursor];
  }
  if (head.type === SDP_END) return [{ tag: head.tag, type: SDP_END }, index];
  throw fail('MLBB_PROTOCOL', 'Protokol MLBB berubah/tidak dikenal.');
};

const decodeSdp = (buffer) => {
  const nodes = [];
  const state = { nodes: 0 };
  let cursor = 0;
  while (cursor < buffer.length) {
    const [node, next] = decodeSdpNode(buffer, cursor, 0, state);
    nodes.push(node);
    cursor = next;
  }
  return nodes;
};

const writeSdpHead = (tag, type) => {
  if (tag < 15) return Buffer.from([(type << 4) | tag]);
  return Buffer.concat([Buffer.from([(type << 4) | 15]), writeVar(tag)]);
};

const encodeSdpNode = (node) => {
  const head = writeSdpHead(node.tag, node.type);
  if (node.type === SDP_INT || node.type === SDP_NEG) {
    return Buffer.concat([head, writeVar(node.type === SDP_NEG ? -node.v : node.v)]);
  }
  if (node.type === SDP_FLOAT) {
    const body = Buffer.alloc(4);
    body.writeFloatLE(node.v);
    return Buffer.concat([head, body]);
  }
  if (node.type === SDP_DOUBLE) {
    const body = Buffer.alloc(8);
    body.writeDoubleLE(node.v);
    return Buffer.concat([head, body]);
  }
  if (node.type === SDP_STRING) {
    return Buffer.concat([head, writeVar(node.raw.length), node.raw]);
  }
  if (node.type === SDP_LIST) {
    return Buffer.concat([head, writeVar(node.items.length), ...node.items.map(encodeSdpNode)]);
  }
  if (node.type === SDP_MAP) {
    const pairs = node.entries.flatMap(([key, value]) => [encodeSdpNode(key), encodeSdpNode(value)]);
    return Buffer.concat([head, writeVar(node.entries.length), ...pairs]);
  }
  if (node.type === SDP_STRUCT) {
    return Buffer.concat([head, ...node.fields.map(encodeSdpNode), writeSdpHead(0, SDP_END)]);
  }
  if (node.type === SDP_END) return head;
  throw fail('MLBB_PROTOCOL', 'Protokol MLBB berubah/tidak dikenal.');
};

const encodeSdp = (nodes) => Buffer.concat(nodes.map(encodeSdpNode));

const sdpTag = (nodes, tag) => (Array.isArray(nodes) ? nodes.find((node) => node.tag === tag) || null : null);

const sdpInt = (nodes, tag, fallback = 0) => {
  const field = sdpTag(nodes, tag);
  if (!field || (field.type !== SDP_INT && field.type !== SDP_NEG)) return fallback;
  return Number(field.v);
};

const sdpBig = (nodes, tag, fallback = '0') => {
  const field = sdpTag(nodes, tag);
  if (!field || (field.type !== SDP_INT && field.type !== SDP_NEG)) return fallback;
  return String(field.v);
};

const sdpText = (nodes, tag) => {
  const field = sdpTag(nodes, tag);
  if (!field || field.type !== SDP_STRING) return null;
  return field.raw.toString('utf8');
};

const setSdp = (nodes, tag, value) => {
  const field = sdpTag(nodes, tag);
  if (!field) throw fail('MLBB_PROTOCOL', 'Template protokol MLBB tidak lengkap.');
  if (typeof value === 'string') {
    field.type = SDP_STRING;
    field.raw = Buffer.from(value, 'utf8');
    delete field.v;
  } else {
    const big = BigInt(value);
    field.type = big < 0n ? SDP_NEG : SDP_INT;
    field.v = big < 0n ? -big : big;
    delete field.raw;
  }
  delete field.items;
  delete field.entries;
  delete field.fields;
  return nodes;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const authWrap = (inner) => {
  const payload = zlib.zstdCompressSync(inner);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0x1000, 0);
  head.writeUInt16BE(payload.length + 4, 2);
  return Buffer.concat([head, payload]);
};

const innerFrame = (opcode, seq, body) => {
  const head = Buffer.alloc(6);
  head.writeUInt32BE(opcode >>> 0, 0);
  head[4] = seq & 0xff;
  head[5] = 0x45;
  return Buffer.concat([head, writeVar(body.length - 1), body]);
};

const parseInner = (raw) => {
  const opcode = raw.readUInt32BE(0);
  for (let index = 4; index < Math.min(raw.length - 1, 24); index += 1) {
    if (raw[index] !== 0x45 && raw[index] !== 0x46) continue;
    const declared = readVar(raw, index + 1);
    const end = declared.next + Number(declared.value) + 1;
    if (end <= raw.length) return { opcode, body: raw.subarray(declared.next, end), consumed: end };
  }
  throw fail('MLBB_PROTOCOL', 'Frame auth MLBB tidak dapat dibaca.');
};

const pushInnerFrames = (raw, push) => {
  let rest = raw;
  while (rest.length >= 7) {
    let frame = null;
    try { frame = parseInner(rest); } catch (error) { frame = null; }
    if (!frame) {
      const zf = readZoneFrame(rest);
      if (!zf) return;
      push({ opcode: zf.opcode, body: zf.body });
      rest = rest.subarray(zf.length);
      continue;
    }
    push({ opcode: frame.opcode, body: frame.body });
    rest = rest.subarray(frame.consumed);
  }
};

const readZoneFrame = (buffer) => {
  if (buffer.length < 9) return null;
  const length = buffer.readUInt32BE(0);
  if (length < 9 || length > buffer.length) return null;
  const opcode = buffer.readUInt32BE(4);
  const limit = Math.min(length - 1, 24);
  for (let index = 8; index < limit; index += 1) {
    if (buffer[index] !== 0x45 && buffer[index] !== 0x46) continue;
    let declared = null;
    try {
      declared = readVar(buffer, index + 1);
    } catch {
      return null;
    }
    const end = declared.next + Number(declared.value) + 1;
    if (end === length) return { length, opcode, body: buffer.subarray(declared.next, end) };
  }
  return { length, opcode, body: buffer.subarray(9, length) };
};

const zoneFrame = (opcode, seq, msgId, body, flag = 0) => {
  const head = Buffer.from([seq & 0xff]);
  const middle = flag ? Buffer.concat([Buffer.from([flag & 0xff]), writeVar(msgId)]) : writeVar(msgId);
  const payload = Buffer.concat([head, middle, Buffer.from([0x45]), writeVar(body.length - 1), body]);
  const outer = Buffer.alloc(8);
  outer.writeUInt32BE(payload.length + 8, 0);
  outer.writeUInt32BE(opcode >>> 0, 4);
  return Buffer.concat([outer, payload]);
};

const isPrivateHost = host => {
   const value = String(host || '').toLowerCase().replace(/^\[|\]$/g, '')
   if (!value || value === 'localhost' || value.endsWith('.local') || value.endsWith('.internal')) return true
   if (value === '::1' || value.startsWith('fe80:') || value.startsWith('fc') || value.startsWith('fd')) return true
   const parts = value.split('.')
   if (parts.length !== 4 || !parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) return false
   const [a, b] = parts.map(Number)
   return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224
}
const validHost = host => {
   const value = String(host || '').trim().toLowerCase()
   if (isPrivateHost(value)) return null
   if (/^\d+\.\d+\.\d+\.\d+$/.test(value)) return value
   return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(value) ? value : null
}
export const parseMlbbServerAddress = value => {
   const match = String(value || '').trim().match(/^([^:\s]+):(\d{1,5})$/)
   const host = match && validHost(match[1])
   const port = match ? Number(match[2]) : 0
   if (!host || port < 1 || port > 65535)
      throw fail('MLBB_PROTOCOL', 'Server zone MLBB mengembalikan alamat tidak valid.')
   return { host, port }
}

class GameLink {
   constructor(host, port, options = {}) {
      this.host = host
      this.port = port
      this.deadline = options.deadline || Date.now() + DEFAULT_TIMEOUT_MS
      this.connectImpl = options.connectImpl || (target => net.connect(target))
      this.buffer = Buffer.alloc(0)
      this.frames = []
      this.waiters = []
      this.failure = null
   }
   remaining() { return this.deadline - Date.now() }
   open() {
      return new Promise((resolve, reject) => {
         if (this.remaining() <= 0) return reject(fail('MLBB_TIMEOUT', 'Server MLBB tidak merespons tepat waktu.'))
         let settled = false
         const timer = setTimeout(() => {
            if (settled) return
            settled = true
            this.socket?.destroy()
            reject(fail('MLBB_TIMEOUT', 'Koneksi ke server MLBB timeout.'))
         }, this.remaining())
         try {
            this.socket = this.connectImpl({ host: this.host, port: this.port })
         } catch (cause) {
            clearTimeout(timer)
            return reject(fail('MLBB_UNAVAILABLE', 'Server MLBB tidak dapat dihubungi.', { cause }))
         }
         this.socket.setNoDelay?.(true)
         this.socket.once('connect', () => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            resolve()
         })
         this.socket.on('data', chunk => {
            try { this.receive(chunk) } catch (error) { this.fail(error) }
         })
         this.socket.on('error', cause => {
            const error = this.failure || fail('MLBB_UNAVAILABLE', 'Koneksi ke server MLBB terputus.', { cause })
            if (!settled) { settled = true; clearTimeout(timer); reject(error) }
            this.fail(error)
         })
         this.socket.on('close', () => {
            if (!settled) {
               settled = true
               clearTimeout(timer)
               reject(fail('MLBB_UNAVAILABLE', 'Koneksi ke server MLBB ditutup.'))
            }
            this.fail(this.failure || fail('MLBB_UNAVAILABLE', 'Koneksi ke server MLBB ditutup.'))
         })
      })
   }
   fail(error) {
      if (!this.failure) this.failure = error
      while (this.waiters.length) this.waiters.shift().reject(this.failure)
      this.socket?.destroy()
   }
   receive(chunk) {
      if (!Buffer.isBuffer(chunk)) chunk = Buffer.from(chunk)
      if (this.buffer.length + chunk.length > MAX_BUFFER_BYTES)
         throw fail('MLBB_PROTOCOL', 'Respons server MLBB terlalu besar.')
      this.buffer = Buffer.concat([this.buffer, chunk])
      for (;;) {
         if (this.buffer.length >= 4 && this.buffer.readUInt16BE(0) === 0x1000) {
            const total = this.buffer.readUInt16BE(2)
            if (total < 4) throw fail('MLBB_PROTOCOL', 'Frame auth MLBB tidak valid.')
            if (this.buffer.length < total) return
            let raw
            try {
               raw = zlib.zstdDecompressSync(this.buffer.subarray(4, total), { maxOutputLength: MAX_FRAME_BYTES })
            } catch (cause) {
               throw fail('MLBB_PROTOCOL', 'Data terkompresi server MLBB tidak dapat dibaca.', { cause })
            }
            if (raw.length > MAX_FRAME_BYTES) throw fail('MLBB_PROTOCOL', 'Respons server MLBB terlalu besar.')
            this.buffer = this.buffer.subarray(total)
            pushInnerFrames(raw, frame => this.push(frame))
            continue
         }
         if (this.buffer.length >= 4) {
            const declared = this.buffer.readUInt32BE(0)
            if (declared > MAX_FRAME_BYTES) throw fail('MLBB_PROTOCOL', 'Frame server MLBB terlalu besar.')
         }
         const frame = readZoneFrame(this.buffer)
         if (!frame) return
         this.buffer = this.buffer.subarray(frame.length)
         this.push(frame)
      }
   }
   push(frame) {
      const waiter = this.waiters.shift()
      if (waiter) waiter.resolve(frame)
      else {
         if (this.frames.length >= 100) return this.fail(fail('MLBB_PROTOCOL', 'Terlalu banyak frame server MLBB.'))
         this.frames.push(frame)
      }
   }
   read() {
      if (this.frames.length) return Promise.resolve(this.frames.shift())
      if (this.failure) return Promise.reject(this.failure)
      const timeout = this.remaining()
      if (timeout <= 0) return Promise.reject(fail('MLBB_TIMEOUT', 'Server MLBB tidak merespons tepat waktu.'))
      return new Promise((resolve, reject) => {
         const entry = {
            resolve: frame => { clearTimeout(timer); resolve(frame) },
            reject: error => { clearTimeout(timer); reject(error) }
         }
         const timer = setTimeout(() => {
            const index = this.waiters.indexOf(entry)
            if (index >= 0) this.waiters.splice(index, 1)
            reject(fail('MLBB_TIMEOUT', 'Server MLBB tidak merespons tepat waktu.'))
         }, timeout)
         this.waiters.push(entry)
      })
   }
   async expect(opcode) {
      for (;;) {
         const frame = await this.read()
         if (frame.opcode === opcode) return frame
      }
   }
   writeRaw(buffer) {
      if (this.failure) throw this.failure
      if (this.remaining() <= 0) throw fail('MLBB_TIMEOUT', 'Server MLBB tidak merespons tepat waktu.')
      this.socket.write(buffer)
   }
   close() { this.socket?.destroy() }
}

const fieldsOf = (node) => (node && node.type === SDP_STRUCT && node.fields) || [];

const sdpPlain = (node) => {
  if (!node) return null;
  if (node.type === SDP_INT || node.type === SDP_NEG) return String(node.v);
  if (node.type === SDP_FLOAT || node.type === SDP_DOUBLE) return Number(node.v);
  if (node.type === SDP_STRING) return node.raw.toString('utf8');
  if (node.type === SDP_LIST) return (node.items || []).map(sdpPlain);
  if (node.type === SDP_MAP) return (node.entries || []).map(([key, value]) => [sdpPlain(key), sdpPlain(value)]);
  if (node.type === SDP_STRUCT) {
    const out = {};
    for (const field of node.fields || []) out[field.tag] = sdpPlain(field);
    return out;
  }
  return null;
};


const sdpTextList = (node) => ((node && node.items) || []).map((item) => (item.type === SDP_STRING ? item.raw.toString('utf8') : String(sdpPlain(item))));

const isoFromSeconds = (seconds) => {
  const value = Number(seconds);
  return Number.isFinite(value) && value > 0 ? new Date(value * 1000).toISOString() : null;
};

const COLLECTION_QUALITY = { 1: 'common', 2: 'exceptional', 3: 'deluxe', 4: 'exquisite', 5: 'grand', 6: 'legend' };

const decodeCollection = (node) => {
  if (!node || node.type !== SDP_STRUCT) return null;
  const fields = node.fields || [];
  const qualities = {};
  for (const [key, value] of (sdpTag(fields, 4) || {}).entries || []) {
    const name = COLLECTION_QUALITY[sdpInt([key], 0)];
    if (name) qualities[name] = sdpInt([value], 0);
  }
  return {
    level: sdpInt(fields, 0),
    points: sdpInt(fields, 1),
    nextLevelPoints: sdpInt(fields, 10),
    qualities,
    maxedQualities: sdpInt(fields, 8),
    season: sdpInt(fields, 9),
  };
};

const decodeAffinity = (node) => ((node && node.items) || []).slice(0, 20).map((item) => {
  const fields = fieldsOf(item);
  return {
    roleId: sdpBig(fields, 0),
    zoneId: sdpInt(fields, 1),
    name: sdpText(fields, 2),
    level: sdpInt(fields, 3),
    relation: sdpInt(fields, 6) === 1 ? 'partner' : 'sibling',
    value: sdpInt(fields, 7),
  };
});

const decodeVisitors = (node) => ((node && node.items) || []).slice(0, 20).map((item) => {
  const fields = fieldsOf(item);
  return {
    roleId: sdpBig(fields, 0),
    zoneId: sdpInt(fields, 1),
    level: sdpInt(fields, 3),
  };
});

const decodePlayerBase = (fields) => {
  const rankLevel = sdpInt(fields, 6);
  return {
    roleId: sdpInt(fields, 0),
    zoneId: sdpInt(fields, 1),
    name: sdpText(fields, 2),
    level: sdpInt(fields, 3),
    rankLevel,
    rank: mlbbRankOf(rankLevel),
    rankPoints: rankLevel,
    highestRankPoints: sdpInt(fields, 148),
    lastLogin: sdpInt(fields, 21),
    lastLoginAt: isoFromSeconds(sdpInt(fields, 21)),
    signature: sdpText(fields, 19),
    creditScore: sdpInt(fields, 20),
    gender: sdpInt(fields, 13),
    status: sdpInt(fields, 15),
    certified: sdpInt(fields, 16) === 1,
    nameDisplay: { title: sdpText(fields, 17), tag: sdpText(fields, 18) },
    totalMatches: sdpInt(fields, 22),
    battleLikes: sdpInt(fields, 24),
    following: sdpInt(fields, 25),
    followers: sdpInt(fields, 149),
    likes: sdpInt(fields, 77),
    watcherNum: sdpInt(fields, 75),
    heroCount: sdpInt(fields, 9),
    skinCount: sdpInt(fields, 10),
    mcl: {
      weekly: sdpPlain(sdpTag(fields, 28)),
      season: sdpPlain(sdpTag(fields, 29)),
    },
    location: sdpTextList(sdpTag(fields, 74)),
    countryCode: sdpText(fields, 136),
    collection: decodeCollection(sdpTag(fields, 118)),
    visitors: decodeVisitors(sdpTag(fields, 27)),
    affinity: decodeAffinity(sdpTag(fields, 82)),
  };
};

const decodeHeroDatas = (nodes) => (nodes || []).map((item) => {
  const fields = fieldsOf(item);
  return {
    heroId: sdpInt(fields, 0),
    matches: sdpInt(fields, 1),
    wins: sdpInt(fields, 2),
    skinId: sdpInt(fields, 3),
    skinSource: sdpInt(fields, 4),
  };
});

const decodeRecordDetail = (fields) => ({
  camp: sdpInt(fields, 1),
  position: sdpInt(fields, 2),
  heroId: sdpInt(fields, 3),
  equipment: ((sdpTag(fields, 4) || {}).items || []).map((item) => sdpInt(fieldsOf(item), 0)),
  kills: sdpInt(fields, 5),
  deaths: sdpInt(fields, 6),
  assists: sdpInt(fields, 7),
  money: sdpInt(fields, 8),
  maxKillNoDeath: sdpInt(fields, 9),
  monsters: sdpInt(fields, 11),
  heroDamage: sdpInt(fields, 12),
  towerDamage: sdpInt(fields, 13),
});

const decodeBattleRecord = (nodes) => (nodes || []).map((item) => {
  const fields = fieldsOf(item);
  return {
    battleId: sdpBig(fields, 0),
    duration: sdpInt(fields, 1),
    time: sdpInt(fields, 2),
    winCamp: sdpInt(fields, 3),
    pvpType: sdpInt(fields, 4),
    valid: sdpInt(fields, 6) === 1,
    detail: decodeRecordDetail(fieldsOf(sdpTag(fields, 7))),
  };
});

const decodeStatsByType = (field) => {
  const out = {};
  for (const [key, value] of field.entries || []) {
    const type = String(sdpInt([key], 0));
    out[type] = {
      matches: sdpInt(value.fields || [], 0),
      wins: sdpInt(value.fields || [], 1),
      mvp: sdpInt(value.fields || [], 2),
      avg: {
        kda: sdpInt(value.fields || [], 8) / 100,
        join: sdpInt(value.fields || [], 9) / 100,
        money: sdpInt(value.fields || [], 10),
        damage: sdpInt(value.fields || [], 11),
        taken: sdpInt(value.fields || [], 12),
        tower: sdpInt(value.fields || [], 13),
      },
      heroes: decodeHeroDatas(((sdpTag(value.fields || [], 66) || {}).items || []).slice(0, 200)),
    };
  }
  return out;
};

const decodeGameStats = (body, roleId, zoneId) => {
  const nodes = decodeSdp(body);
  const root = sdpTag(nodes, 0) || { fields: [] };
  const fields = root.fields || [];
  const base = sdpTag(fields, 19);
  const baseFields = base && base.fields ? base.fields : [];
  const total = sdpInt(fields, 0);
  const wins = sdpInt(fields, 1);
  return {
    roleId: sdpInt(fields, 17) || roleId,
    zoneId: sdpInt(fields, 18) || zoneId,
    name: sdpText(baseFields, 2),
    totalMatches: total,
    wins,
    losses: Math.max(0, total - wins),
    winRate: total > 0 ? Number(((wins / total) * 100).toFixed(2)) : 0,
    weekMatches: sdpInt(fields, 2),
    weekScore: sdpInt(fields, 3),
    reputation: sdpInt(fields, 4),
    mvp: sdpInt(fields, 5),
    loseMvp: sdpInt(fields, 23),
    kills: {
      double: sdpInt(fields, 6),
      triple: sdpInt(fields, 7),
      quadra: sdpInt(fields, 8),
      penta: sdpInt(fields, 9),
      overFive: sdpInt(fields, 10),
    },
    avg: {
      kda: sdpInt(fields, 11) / 100,
      join: sdpInt(fields, 12) / 100,
      money: sdpInt(fields, 13),
      damage: sdpInt(fields, 14),
      taken: sdpInt(fields, 15),
      tower: sdpInt(fields, 16),
    },
    seasonMaxRankId: sdpInt(fields, 24),
    displayAchieveId: sdpInt(fields, 20),
    beSupport: sdpInt(fields, 25),
    profile: decodePlayerBase(baseFields),
    heroes: decodeHeroDatas(((sdpTag(fields, 30) || {}).items || []).slice(0, 200)),
    matches: decodeBattleRecord(((sdpTag(fields, 31) || {}).items || []).slice(0, 10)),
    byType: decodeStatsByType(sdpTag(fields, 32) || { entries: [] }),
  };
};


const cleanText = (value, max = 120) => typeof value === 'string'
   ? value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max) || null : null
const cleanNumber = value => Number.isFinite(Number(value)) ? Number(value) : 0
const cleanList = (value, max, map) => Array.isArray(value) ? value.slice(0, max).map(map).filter(Boolean) : []

export const cleanMlbbProfile = (profile, roleId, zoneId) => {
   if (!profile || typeof profile !== 'object') return null
   const collection = profile.collection && typeof profile.collection === 'object' ? {
      level: cleanNumber(profile.collection.level),
      points: cleanNumber(profile.collection.points),
      nextLevelPoints: cleanNumber(profile.collection.nextLevelPoints),
      qualities: Object.fromEntries(['common', 'exceptional', 'deluxe', 'exquisite', 'grand', 'legend']
         .filter(key => Number.isFinite(Number(profile.collection.qualities?.[key])))
         .map(key => [key, cleanNumber(profile.collection.qualities[key])]))
   } : null
   return {
      roleId: cleanNumber(profile.roleId) || roleId,
      zoneId: cleanNumber(profile.zoneId) || zoneId,
      name: cleanText(profile.name, 80),
      level: cleanNumber(profile.level),
      gender: cleanNumber(profile.gender),
      status: cleanNumber(profile.status),
      certified: profile.certified === true,
      signature: cleanText(profile.signature, 160),
      creditScore: cleanNumber(profile.creditScore),
      lastLoginAt: cleanText(profile.lastLoginAt, 40),
      rank: profile.rank && typeof profile.rank === 'object' ? {
         level: cleanNumber(profile.rank.level),
         name: cleanText(profile.rank.name, 40),
         division: cleanText(profile.rank.division, 10),
         fullName: cleanText(profile.rank.fullName, 60)
      } : mlbbRankOf(profile.rankLevel || profile.rankPoints),
      rankPoints: cleanNumber(profile.rankPoints),
      highestRankPoints: cleanNumber(profile.highestRankPoints),
      nameDisplay: {
         title: cleanText(profile.nameDisplay?.title, 80),
         tag: cleanText(profile.nameDisplay?.tag, 40)
      },
      totalMatches: cleanNumber(profile.totalMatches),
      likes: cleanNumber(profile.likes),
      battleLikes: cleanNumber(profile.battleLikes),
      followers: cleanNumber(profile.followers),
      following: cleanNumber(profile.following),
      watcherNum: cleanNumber(profile.watcherNum),
      heroCount: cleanNumber(profile.heroCount),
      skinCount: cleanNumber(profile.skinCount),
      location: cleanList(profile.location, 4, item => cleanText(item, 60)),
      countryCode: cleanText(profile.countryCode, 8),
      mcl: {
         weekly: cleanList(profile.mcl?.weekly, 4, item => cleanText(String(item), 30)),
         season: cleanList(profile.mcl?.season, 4, item => cleanText(String(item), 30))
      },
      collection,
      visitors: cleanList(profile.visitors, 10, item => item && typeof item === 'object' ? {
         roleId: cleanText(String(item.roleId ?? ''), 30),
         zoneId: cleanNumber(item.zoneId),
         level: cleanNumber(item.level),
         faceId: cleanNumber(item.faceId)
      } : null),
      affinity: cleanList(profile.affinity, 10, item => item && typeof item === 'object' ? {
         roleId: cleanText(String(item.roleId ?? ''), 30),
         zoneId: cleanNumber(item.zoneId),
         name: cleanText(item.name, 80),
         relation: cleanText(item.relation, 30)
      } : null)
   }
}

const cleanHero = hero => hero && typeof hero === 'object' ? {
   heroId: cleanNumber(hero.heroId),
   matches: cleanNumber(hero.matches),
   wins: cleanNumber(hero.wins),
   winRate: cleanNumber(hero.matches) > 0 ? Number((cleanNumber(hero.wins) / cleanNumber(hero.matches) * 100).toFixed(2)) : 0
} : null
const cleanAvg = avg => ({
   kda: cleanNumber(avg?.kda), join: cleanNumber(avg?.join), money: cleanNumber(avg?.money),
   damage: cleanNumber(avg?.damage), taken: cleanNumber(avg?.taken), tower: cleanNumber(avg?.tower)
})

export const cleanMlbbStats = (stats, roleId, zoneId) => {
   if (!stats || typeof stats !== 'object') return null
   const byType = {}
   for (const [type, value] of Object.entries(stats.byType || {}).slice(0, 30)) {
      if (!/^\d{1,4}$/.test(type) || !value || typeof value !== 'object') continue
      byType[type] = {
         matches: cleanNumber(value.matches), wins: cleanNumber(value.wins), mvp: cleanNumber(value.mvp),
         winRate: cleanNumber(value.matches) > 0 ? Number((cleanNumber(value.wins) / cleanNumber(value.matches) * 100).toFixed(2)) : 0,
         avg: cleanAvg(value.avg)
      }
   }
   return {
      roleId: cleanNumber(stats.roleId) || roleId,
      zoneId: cleanNumber(stats.zoneId) || zoneId,
      name: cleanText(stats.name, 80),
      totalMatches: cleanNumber(stats.totalMatches),
      wins: cleanNumber(stats.wins),
      losses: cleanNumber(stats.losses),
      winRate: cleanNumber(stats.winRate),
      weekMatches: cleanNumber(stats.weekMatches),
      reputation: cleanNumber(stats.reputation),
      mvp: cleanNumber(stats.mvp),
      loseMvp: cleanNumber(stats.loseMvp),
      kills: {
         double: cleanNumber(stats.kills?.double), triple: cleanNumber(stats.kills?.triple),
         quadra: cleanNumber(stats.kills?.quadra), penta: cleanNumber(stats.kills?.penta),
         overFive: cleanNumber(stats.kills?.overFive)
      },
      avg: cleanAvg(stats.avg),
      heroes: cleanList(stats.heroes, 200, cleanHero),
      matches: cleanList(stats.matches, 10, match => match && typeof match === 'object' ? {
         duration: cleanNumber(match.duration),
         time: cleanNumber(match.time),
         win: Number(match.winCamp) > 0 && Number(match.detail?.camp) === Number(match.winCamp),
         pvpType: cleanNumber(match.pvpType),
         valid: match.valid !== false,
         detail: {
            heroId: cleanNumber(match.detail?.heroId),
            kills: cleanNumber(match.detail?.kills),
            deaths: cleanNumber(match.detail?.deaths),
            assists: cleanNumber(match.detail?.assists),
            money: cleanNumber(match.detail?.money),
            heroDamage: cleanNumber(match.detail?.heroDamage),
            towerDamage: cleanNumber(match.detail?.towerDamage)
         }
      } : null),
      byType,
      profile: stats.profile ? cleanMlbbProfile(stats.profile, roleId, zoneId) : null
   }
}

class GameSession {
   constructor(link, auth, options = {}) {
      this.link = link
      this.auth = auth
      this.deadline = options.deadline
      this.msgId = 0
      this.seq = 0
   }
   async request(opcode, expect, body, flag = 0, retries = 1) {
      let error = null
      for (let attempt = 0; attempt <= retries; attempt += 1) {
         try {
            this.msgId += 1
            this.seq = (this.seq % 250) + 1
            this.link.writeRaw(zoneFrame(opcode, flag ? 1 : this.seq, this.msgId, body, flag))
            return await this.link.expect(expect)
         } catch (cause) {
            error = cause
            if (attempt >= retries || this.deadline - Date.now() <= 800) break
            await sleep(Math.min(700, Math.max(0, this.deadline - Date.now() - 100)))
         }
      }
      throw error
   }
   async profile(roleId, zoneId) {
      const nodes = decodeSdp(Buffer.from(GAME_TEMPLATES.battleData, 'base64'))
      setSdp(nodes[0].fields, 0, roleId)
      setSdp(nodes[0].fields, 1, zoneId)
      const frame = await this.request(GAME_OP_PROFILE, GAME_OP_PROFILE_SC, encodeSdp(nodes))
      const fields = decodeSdp(frame.body)
      const base = sdpTag(fields, 0) || { fields: [] }
      const profile = cleanMlbbProfile({ roleId, zoneId, ...decodePlayerBase(base.fields || []) }, roleId, zoneId)
      if (!profile.name && !profile.level)
         throw fail('MLBB_NOT_FOUND', 'Pemain MLBB tidak ditemukan. Periksa role ID dan zone ID.')
      return profile
   }
   async stats(roleId, zoneId) {
      const nodes = decodeSdp(Buffer.from(GAME_TEMPLATES.battleData, 'base64'))
      setSdp(nodes[0].fields, 0, roleId)
      setSdp(nodes[0].fields, 1, zoneId)
      const frame = await this.request(GAME_OP_STATS, GAME_OP_STATS_SC, encodeSdp(nodes), 1, 2)
      return cleanMlbbStats(decodeGameStats(frame.body, roleId, zoneId), roleId, zoneId)
   }
   close() { this.link.close() }
}

const gameAuth = async options => {
   const host = validHost(options.authHost || GAME_AUTH_HOST)
   const port = Number(options.authPort || GAME_AUTH_PORT)
   if (!host || port < 1 || port > 65535) throw fail('MLBB_PROTOCOL', 'Alamat auth MLBB tidak valid.')
   const link = new GameLink(host, port, options)
   await link.open()
   try {
      link.writeRaw(authWrap(Buffer.from(GAME_TEMPLATES.loginInner, 'base64')))
      const authFrame = await link.expect(GAME_OP_AUTH_SC)
      const authRoot = sdpTag(decodeSdp(authFrame.body), 0) || { fields: [] }
      const authNodes = authRoot.fields || []
      const account = sdpInt(authNodes, 0)
      const sessionKey = sdpText(authNodes, 1)
      const ip = sdpText(authNodes, 7)
      const zoneField = sdpTag(authNodes, 2)
      const zoneId = zoneField?.fields ? sdpInt(zoneField.fields, 0) : options.zoneId
      if (!account || !sessionKey) throw fail('MLBB_AUTH', 'Guest login MLBB ditolak server. Coba lagi nanti.')
      const upgrade = decodeSdp(Buffer.from(GAME_TEMPLATES.checkUpgrade, 'base64'))
      setSdp(upgrade[0].fields, 0, account)
      setSdp(upgrade[0].fields, 1, sessionKey)
      setSdp(upgrade[0].fields, 2, GAME_VERSION)
      setSdp(upgrade[0].fields, 10, ip)
      link.writeRaw(authWrap(innerFrame(GAME_OP_UPGRADE, 1, encodeSdp(upgrade))))
      const upgradeFrame = await link.expect(GAME_OP_UPGRADE_SC)
      const upgradeNodes = (sdpTag(decodeSdp(upgradeFrame.body), 0) || { fields: [] }).fields || []
      const address = parseMlbbServerAddress(sdpText(upgradeNodes, 1))
      return { account, sessionKey, ip, zoneId, ...address }
   } finally {
      link.close()
   }
}

const guestLogin = async options => {
   if (typeof zlib.zstdCompressSync !== 'function' || typeof zlib.zstdDecompressSync !== 'function')
      throw fail('MLBB_UNAVAILABLE', 'Runtime bot belum mendukung zstd untuk protokol MLBB.')
   const auth = await gameAuth(options)
   const link = new GameLink(auth.host, auth.port, options)
   await link.open()
   const session = new GameSession(link, auth, options)
   try {
      const connect = decodeSdp(Buffer.from(GAME_TEMPLATES.netConnect, 'base64'))
      setSdp(connect[0].fields, 0, auth.account)
      setSdp(connect[0].fields, 1, auth.sessionKey)
      setSdp(connect[0].fields, 2, auth.zoneId)
      setSdp(connect[0].fields, 7, auth.ip)
      setSdp(connect[0].fields, 4, GAME_VERSION)
      setSdp(connect[0].fields, 17, GAME_VERSION)
      const reply = await session.request(GAME_OP_CONNECT, GAME_OP_CONNECT_SC, encodeSdp(connect))
      let rejectCode = null
      const findCode = nodes => {
         for (const node of nodes || []) {
            if (node.type === SDP_INT && Number(node.v) > 0) return Number(node.v)
            if (node.type === SDP_STRUCT) {
               const nested = findCode(node.fields)
               if (nested) return nested
            }
         }
         return null
      }
      try { rejectCode = findCode(decodeSdp(reply.body)) } catch { /* frame kosong = diterima */ }
      if (rejectCode)
         throw fail('MLBB_ZONE_REJECTED', `Server zone MLBB menolak sesi guest (kode ${rejectCode}); protokol/versi klien mungkin berubah.`)
      const roleDelay = Math.min(2000, Math.max(0, Number(options.roleDelay ?? 350) || 0))
      if (roleDelay) await sleep(Math.min(roleDelay, Math.max(0, options.deadline - Date.now())))
      await session.request(GAME_OP_ROLE, GAME_OP_ROLE_SC, Buffer.from(GAME_TEMPLATES.roleInit, 'base64'), 0, 2)
      return session
   } catch (error) {
      link.close()
      throw error
   }
}

// Mutex guest global: login guest yang paralel saling membatalkan, jadi
// satu sesi pada satu waktu; antrean singkat lalu tolak jujur.
let guestActive = false
const guestQueue = []
const acquireGuest = (queueTimeoutMs, now = Date.now) => new Promise((resolve, reject) => {
   if (!guestActive) {
      guestActive = true
      return resolve()
   }
   if (guestQueue.length >= MAX_QUEUE)
      return reject(fail('MLBB_BUSY', 'Antrean stalker MLBB penuh. Coba lagi sebentar.'))
   const entry = { resolve, reject, timer: null }
   entry.timer = setTimeout(() => {
      const index = guestQueue.indexOf(entry)
      if (index >= 0) guestQueue.splice(index, 1)
      reject(fail('MLBB_BUSY', 'Antrean stalker MLBB terlalu lama. Coba lagi sebentar.'))
   }, queueTimeoutMs)
   entry.timer.unref?.()
   guestQueue.push(entry)
})
const releaseGuest = () => {
   const next = guestQueue.shift()
   if (!next) {
      guestActive = false
      return
   }
   clearTimeout(next.timer)
   next.resolve()
}
export const mlbbGuestQueueState = () => ({ active: guestActive, queued: guestQueue.length })

export const mlbbStalk = async (target, options = {}) => {
   const ids = parseMlbbTarget(target, options.zoneId)
   const timeoutMs = Math.min(60_000, Math.max(1000, Number(options.timeoutMs) || DEFAULT_TIMEOUT_MS))
   const queueTimeoutMs = Math.min(120_000, Math.max(0, Number(options.queueTimeoutMs ?? DEFAULT_QUEUE_TIMEOUT_MS) || 0))
   await acquireGuest(queueTimeoutMs)
   const result = { roleId: ids.roleId, zoneId: ids.zoneId, profile: null, stats: null, errors: {} }
   let session = null
   try {
      const deadline = Date.now() + timeoutMs
      const sessionOptions = { ...options, deadline }
      // Socket injectable untuk test; produksi memakai net.connect.
      session = options.sessionImpl
         ? await options.sessionImpl(ids, sessionOptions)
         : await guestLogin(sessionOptions)
      for (const key of ['profile', 'stats']) {
         try {
            result[key] = await session[key](ids.roleId, ids.zoneId)
         } catch (error) {
            result.errors[key] = error instanceof MlbbError ? error : fail('MLBB_UNAVAILABLE', 'Data MLBB tidak dapat diambil.', { cause: error })
            if (result.errors[key].code === 'MLBB_TIMEOUT') break
         }
      }
      if (!result.profile && result.stats?.name)
         result.profile = cleanMlbbProfile(result.stats.profile || { name: result.stats.name }, ids.roleId, ids.zoneId)
      if (!result.profile && !result.stats) {
         const first = result.errors.profile || result.errors.stats
         throw first || fail('MLBB_UNAVAILABLE', 'Data MLBB tidak dapat diambil.')
      }
      return result
   } finally {
      try { session?.close() } catch { /* abaikan */ }
      releaseGuest()
   }
}
