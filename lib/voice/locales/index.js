// SCROLL Voice Platform v4.1 -- Zero-Hardcode Multi-Locale Registry (`lib/voice/locales/index.js`).
// Allows Signed Packs or Host Adapters to register any locale pack (`vi`, `en`, `ko`, `id`, ...)
// dynamically without hardcoding language packs inside `voice-engine.js` or `voice/core/*`.
// Pure ASCII OSS source, zero runtime dependencies.
import { enUSPack } from './en-US/pack.js';
import { viVNPack } from './vi-VN/pack.js';

const registry = new Map([
  ['en', enUSPack],
  ['en-us', enUSPack],
  ['vi', viVNPack],
  ['vi-vn', viVNPack],
]);

export function normalizeLocaleTag(locale) {
  return String(locale || 'en').trim().toLowerCase().replace(/_/g, '-');
}

export function registerVoiceLocalePack(localeTag, pack) {
  const key = normalizeLocaleTag(localeTag || pack?.locale || pack?.lang);
  if (!key || !pack || typeof pack !== 'object') {
    throw new Error('ERR_INVALID_VOICE_LOCALE_PACK');
  }
  registry.set(key, pack);
  const baseLang = key.split('-')[0];
  if (baseLang && !registry.has(baseLang)) {
    registry.set(baseLang, pack);
  }
  return key;
}

export function resolveVoiceLocalePack(locale, { customPack = null } = {}) {
  if (customPack && typeof customPack === 'object') return customPack;
  const tag = normalizeLocaleTag(locale);
  if (registry.has(tag)) return registry.get(tag);
  const baseLang = tag.split('-')[0];
  if (baseLang && registry.has(baseLang)) return registry.get(baseLang);
  return enUSPack;
}

export function listRegisteredVoiceLocales() {
  return [...new Set([...registry.values()].map((p) => p.locale || p.lang).filter(Boolean))].sort();
}
