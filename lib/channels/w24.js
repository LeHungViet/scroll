// SCROLL 2.32 -- DEPRECATED alias, removed in 2.33.0.
// The product-specific relay channel moved to the integration package `@agentpro/scroll-channel-w24`.
// This module keeps 2.31 imports from `@agentpro/scroll` and `@agentpro/scroll/channels` working: it
// re-exports the same constants and wraps each function to emit one DeprecationWarning on first use.
import * as channel from '../../packages/scroll-channel-w24/src/w24.js';
import { warnDeprecatedOnce } from '../deprecation.js';

function deprecated(name) {
  const impl = channel[name];
  const wrapped = function (...args) {
    warnDeprecatedOnce('SCROLL_DEP_CHANNEL_ALIAS', 'Importing the relay channel from @agentpro/scroll is deprecated; import it from @agentpro/scroll-channel-w24');
    return impl.apply(this, args);
  };
  Object.defineProperty(wrapped, 'name', { value: name });
  return wrapped;
}

export {
  W24_CONTROL_DEFAULT_MAX_SKEW_SEC,
  W24_CONTROL_PROTOCOL,
  W24_DEFAULT_MAX_HOPS,
  W24_DEFAULT_MEDIA_MAX_BYTES,
  W24_KINDS,
  W24_RESPOND_MODES,
  W24_WEBHOOK_DEFAULT_MAX_SKEW_SEC,
  W24_WEBHOOK_PROTOCOL,
} from '../../packages/scroll-channel-w24/src/w24.js';

export const assertSafeMediaUrl = deprecated('assertSafeMediaUrl');
export const buildBlossomAuthHeader = deprecated('buildBlossomAuthHeader');
export const buildImetaTag = deprecated('buildImetaTag');
export const buildNip42AuthEvent = deprecated('buildNip42AuthEvent');
export const buildNip98Header = deprecated('buildNip98Header');
export const createNonceReplayGuard = deprecated('createNonceReplayGuard');
export const createW24Client = deprecated('createW24Client');
export const deriveW24ControlKey = deprecated('deriveW24ControlKey');
export const evaluateW24Access = deprecated('evaluateW24Access');
export const extractInlineMediaAttachments = deprecated('extractInlineMediaAttachments');
export const formatW24PeerUntrustedEnvelope = deprecated('formatW24PeerUntrustedEnvelope');
export const httpRelayOf = deprecated('httpRelayOf');
export const isPrivateOrBlockedIp = deprecated('isPrivateOrBlockedIp');
export const isVerifiedStrictDm = deprecated('isVerifiedStrictDm');
export const mergeW24Attachments = deprecated('mergeW24Attachments');
export const normalizeW24Event = deprecated('normalizeW24Event');
export const parseAuthTag = deprecated('parseAuthTag');
export const parseImetaTags = deprecated('parseImetaTags');
export const serializeAuthTag = deprecated('serializeAuthTag');
export const signW24AgentEvent = deprecated('signW24AgentEvent');
export const signW24Control = deprecated('signW24Control');
export const signW24Webhook = deprecated('signW24Webhook');
export const verifyW24Control = deprecated('verifyW24Control');
export const verifyW24Webhook = deprecated('verifyW24Webhook');
export const wsRelayOf = deprecated('wsRelayOf');
