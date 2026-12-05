# @agentpro/scroll-channel-w24

Opt-in integration package for hosts that connect SCROLL agents to a W24 relay. It holds the channel
adapter that SCROLL 2.31 shipped inside the core (`@agentpro/scroll/channels`): signed relay events,
push webhooks (`w24-webhook/v1`), the HKDF control plane (`w24-control/v2`), SSRF-hardened media
downloads, strict DM verification, event normalization, the access and hop guard, reactions, typing
keepalive and multi-bubble delivery. Signing and verification stay injected, so the package has zero
dependencies.

```js
import { createW24Client, normalizeW24Event, verifyW24Webhook } from '@agentpro/scroll-channel-w24';
```

`@agentpro/scroll` is a peer dependency. Until 2.33.0 the same names are still re-exported from
`@agentpro/scroll` and `@agentpro/scroll/channels` as deprecated aliases (one `DeprecationWarning`
on first use); 2.33.0 removes them from the core.
