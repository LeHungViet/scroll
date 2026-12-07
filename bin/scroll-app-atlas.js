#!/usr/bin/env node
/**
 * SCROLL App Atlas Compiler & Live Sync CLI (`scroll-app-atlas/v1`).
 * Zero external dependencies, Node >= 20, cross-platform (Linux / macOS / Windows).
 *
 * Compiles one or more application repositories into a deterministic `scroll-app-atlas/v1`
 * payload and optionally hot-reloads it to any compatible Agent Hub / Bot Room endpoint
 * using `mode: "merge"` (single-repo CI safe — never clobbers sibling apps) or `"replace"`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { compileAppAtlas, renderAtlasMarkdownFiles } from '../lib/app-atlas-compiler.js';

export function parseCliArgs(argv) {
  const out = {
    repoDir: process.cwd(),
    appId: '',
    appName: '',
    publicUrl: '',
    botroomUrl: process.env.BOTROOM_URL || '',
    agentId: process.env.BOTROOM_AGENT_ID || '',
    nodeToken: process.env.BOTROOM_NODE_TOKEN || '',
    mode: process.env.ATLAS_SYNC_MODE || 'merge',
    outFile: '',
    outMarkdownDir: '',
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') { out.dryRun = true; continue; }
    if (!a.startsWith('--') || i + 1 >= argv.length) continue;
    const val = argv[++i];
    switch (a) {
      case '--repo-dir': out.repoDir = val; break;
      case '--app-id': out.appId = val; break;
      case '--app-name': out.appName = val; break;
      case '--public-url': out.publicUrl = val; break;
      case '--botroom-url': out.botroomUrl = val; break;
      case '--agent-id': out.agentId = val; break;
      case '--node-token': out.nodeToken = val; break;
      case '--mode': out.mode = val; break;
      case '--out': out.outFile = val; break;
      case '--out-markdown-dir': out.outMarkdownDir = val; break;
      default: break;
    }
  }
  return out;
}

export async function runScrollAppAtlasSync(opts, { fetchImpl = globalThis.fetch } = {}) {
  const repoDir = path.resolve(opts.repoDir || process.cwd());
  const appId = String(opts.appId || '').trim();
  const appName = String(opts.appName || appId).trim();
  const publicUrl = String(opts.publicUrl || '').trim();
  const mode = String(opts.mode || 'merge').trim().toLowerCase();

  if (!appId) throw new Error('ERR_MISSING_APP_ID: pass --app-id <id>');
  if (!publicUrl) throw new Error('ERR_MISSING_PUBLIC_URL: pass --public-url <https://...>');
  if (mode !== 'merge' && mode !== 'replace') {
    throw new Error(`ERR_INVALID_MODE: expected "merge" or "replace", got "${mode}"`);
  }

  const atlas = compileAppAtlas({ apps: [{ app: appId, name: appName, publicUrl, repoDir }] });

  if (opts.outFile) {
    const outPath = path.resolve(opts.outFile);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(atlas, null, 2) + '\n', 'utf8');
  }
  if (opts.outMarkdownDir) {
    const mdDir = path.resolve(opts.outMarkdownDir);
    fs.mkdirSync(mdDir, { recursive: true });
    const files = renderAtlasMarkdownFiles(atlas);
    for (const [name, content] of Object.entries(files)) {
      fs.writeFileSync(path.join(mdDir, name), content, 'utf8');
    }
  }

  const appStats = atlas.apps[appId]?.stats || {};
  const summary = {
    ok: true,
    step: 'compile',
    app: appId,
    sourceSha: atlas.apps[appId]?.sourceSha || '',
    atlasHash: atlas.atlasHash,
    mode,
    stats: appStats,
  };

  const botroomUrl = String(opts.botroomUrl || '').trim().replace(/\/+$/, '');
  const agentId = String(opts.agentId || '').trim();
  const nodeToken = String(opts.nodeToken || '').trim();

  if (opts.dryRun || !botroomUrl || !agentId) {
    return { ...summary, pushed: false };
  }
  if (!nodeToken) {
    throw new Error('ERR_MISSING_NODE_TOKEN: set BOTROOM_NODE_TOKEN or pass --node-token');
  }

  const endpoint = `${botroomUrl}/agent-node/v1/companion/app-atlas`;
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${nodeToken}`,
    },
    body: JSON.stringify({ agentId, mode, atlas }),
  });
  const body = await res.json().catch(() => ({ status: res.status }));
  if (!res.ok) {
    throw new Error(`ERR_ATLAS_PUSH_FAILED (${res.status}): ${JSON.stringify(body)}`);
  }
  return {
    ...summary,
    pushed: true,
    endpoint,
    remote: body,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  runScrollAppAtlasSync(parseCliArgs(process.argv.slice(2)))
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error(err instanceof Error ? err.message : String(err));
      process.exit(1);
    });
}
