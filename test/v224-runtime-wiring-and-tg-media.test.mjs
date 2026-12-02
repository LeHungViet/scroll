import assert from 'node:assert/strict';
import test from 'node:test';
import { validateAlertRuntimeWiring, createApprovalStore } from '../index.js';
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
