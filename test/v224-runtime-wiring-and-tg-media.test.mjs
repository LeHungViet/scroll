import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  validateAlertRuntimeWiring,
  createApprovalStore,
  parseImetaTags,
  extractInlineMediaAttachments,
  normalizeW24Event,
  createW24Client,
} from '../index.js';
import {
  createTelegramApi,
  normalizeTelegramFilePath,
  encodeTelegramFilePath,
} from '../packages/scroll-telegram/src/telegram-api.js';

test('validateAlertRuntimeWiring catches missing tools.executeTool and approvalStore.issue/consume before runtime taps', () => {
  const missingBoth = validateAlertRuntimeWiring({});
  assert.equal(missingBoth.ok, false);
  assert.deepEqual(missingBoth.missing, ['tool_registry_unavailable', 'approval_store_unavailable']);

  const missingApproval = validateAlertRuntimeWiring({
    tools: { executeTool: async () => ({ ok: true }) },
    approvalStore: null,
  });
  assert.equal(missingApproval.ok, false);
  assert.deepEqual(missingApproval.missing, ['approval_store_unavailable']);

  const realStore = createApprovalStore();
  const okRes = validateAlertRuntimeWiring({
    tools: { executeTool: async () => ({ ok: true }) },
    approvalStore: realStore,
  });
  assert.equal(okRes.ok, true);
  assert.deepEqual(okRes.missing, []);
});

test('scroll-telegram downloadFile normalizes Local Bot API absolute paths, encodes spaces/symbols, and blocks traversal', async () => {
  const token = '123456:ABC_def-789';
  assert.equal(
    normalizeTelegramFilePath(`/var/lib/telegram-bot-api/${token}/photos/file 01#v2.jpg`, token),
    'photos/file 01#v2.jpg',
  );
  assert.equal(
    encodeTelegramFilePath('photos/file 01#v2.jpg'),
    'photos/file%2001%23v2.jpg',
  );
  assert.throws(
    () => normalizeTelegramFilePath(`/var/lib/telegram-bot-api/${token}/../secret.txt`, token),
    /ERR_INVALID_TELEGRAM_FILE_PATH:traversal/,
  );

  let seenUrl = '';
  const api = createTelegramApi({
    token,
    apiBaseUrl: 'http://tg-local.internal:8080',
    fetchImpl: async (url) => {
      seenUrl = String(url);
      return {
        ok: true,
        status: 200,
        arrayBuffer: async () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]).buffer,
      };
    },
  });
  const buf = await api.downloadFile(`/var/lib/telegram-bot-api/${token}/documents/Report Q4 #1.pdf`);
  assert.equal(seenUrl, `http://tg-local.internal:8080/file/bot${token}/documents/Report%20Q4%20%231.pdf`);
  assert.equal(buf.length, 4);
});

test('scroll W24 parses w24-imeta + Markdown inline /w24-media/ images and downloads via Blossom BUD-01 + safe 302 signed redirect', async () => {
  const sha = 'a'.repeat(64);
  const url = `https://chat.example.com/acme/w24-media/${sha}.png`;

  // 1. Both w24-imeta tags and Markdown ![image.png](<url>) are extracted and deduplicated
  const fromTags = parseImetaTags([['w24-imeta', `url ${url}`, 'filename screen.png']]);
  assert.equal(fromTags.length, 1);
  assert.equal(fromTags[0].sha256, sha);
  assert.equal(fromTags[0].mimeType, 'image/png');
  assert.equal(fromTags[0].alt, 'screen.png');

  const fromMd = extractInlineMediaAttachments(`Please check this\n\n![image.png](<${url}>)`);
  assert.equal(fromMd.length, 1);
  assert.equal(fromMd[0].url, url);
  assert.equal(fromMd[0].sha256, sha);
  assert.equal(fromMd[0].mimeType, 'image/png');

  // External non-w24-media Markdown image must NOT be auto-extracted when allowedOrigins is omitted
  assert.equal(extractInlineMediaAttachments('![tracker](https://evil.example/pixel.png)').length, 0);

  const norm = normalizeW24Event({
    id: 'e'.repeat(64),
    kind: 9,
    pubkey: '1'.repeat(64),
    created_at: 1796270400,
    content: `Check case\n\n![image.png](<${url}>)`,
    tags: [['h', '7e93eca3-6e11-4206-bdeb-098aa1bffd40']],
  }, {
    botPubkey: '2'.repeat(64),
    ownerPubkey: '1'.repeat(64),
    channelMeta: { id: '7e93eca3-6e11-4206-bdeb-098aa1bffd40', isDm: true, participants: ['1'.repeat(64), '2'.repeat(64)] },
  });
  assert.equal(norm.attachments.length, 1);
  assert.equal(norm.attachments[0].url, url);

  // 2. downloadMedia signs Blossom BUD-01 (kind 24242) with x=sha, appends ?w=original, follows 302 to sibling signed /m/, strips Auth, blocks evil redirects
  const calls = [];
  const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
  const client = createW24Client({
    relayUrl: 'wss://relay.example.com',
    secretBytes: crypto.randomBytes(32),
    pubkey: '2'.repeat(64),
    allowedMediaOrigins: ['https://chat.example.com', 'https://relay.example.com'],
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    finalizeEvent: (ev) => ({ ...ev, id: 'f'.repeat(64), pubkey: '2'.repeat(64), sig: '0'.repeat(128) }),
    fetchImpl: async (reqUrl, init) => {
      calls.push({ url: String(reqUrl), headers: init?.headers || {}, redirect: init?.redirect });
      if (String(reqUrl).includes('/w24-media/')) {
        return {
          ok: false,
          status: 302,
          headers: new Headers({ location: `https://media.example.com/m/signedtok/acme/${sha}/original.png` }),
          body: null,
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'image/png', 'content-length': String(fakePng.length) }),
        arrayBuffer: async () => fakePng,
      };
    },
  });
  const dl = await client.downloadMedia(url);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.includes('w=original'), 'Must request ?w=original for full screenshot fidelity');
  assert.equal(calls[0].redirect, 'manual');
  const authHeader = String(calls[0].headers.Authorization || '');
  assert.ok(authHeader.startsWith('Nostr '));
  const authEv = JSON.parse(Buffer.from(authHeader.slice(6), 'base64').toString('utf8'));
  assert.equal(authEv.kind, 24242, 'Must sign Blossom BUD-01 kind:24242 for /w24-media/');
  assert.ok(authEv.tags.some((t) => t[0] === 'x' && t[1] === sha));
  assert.equal(calls[1].headers.Authorization, undefined, 'Must strip Authorization header on signed CDN redirect hop');
  assert.deepEqual(dl.buffer, fakePng);

  // 3. Open redirect to attacker domain MUST fail closed
  const evilClient = createW24Client({
    relayUrl: 'wss://relay.example.com',
    secretBytes: crypto.randomBytes(32),
    pubkey: '2'.repeat(64),
    allowedMediaOrigins: ['https://chat.example.com'],
    dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    finalizeEvent: (ev) => ({ ...ev, id: 'f'.repeat(64), pubkey: '2'.repeat(64), sig: '0'.repeat(128) }),
    fetchImpl: async () => ({
      ok: false,
      status: 302,
      headers: new Headers({ location: `https://attacker.evil/m/signedtok/acme/${sha}/original.png` }),
      body: null,
    }),
  });
  await assert.rejects(() => evilClient.downloadMedia(url), /ERR_W24_REDIRECT_ORIGIN_NOT_ALLOWED/);
});
