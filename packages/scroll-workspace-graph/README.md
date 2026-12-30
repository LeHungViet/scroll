# `@agentpro/scroll-workspace-graph`

Zero-dependency Workspace Knowledge Graph engine for SCROLL `v2.34.0` (§81).

## Capabilities
- **19 Canonical Node Kinds** (8 structural + 11 epistemic & kinetic) and **4 Epistemic Planes** (`world_fact`, `agent_experience`, `mental_model`, `evolving_belief`).
- **True Bi-Temporal Claims** (`[validFromMs, validToMs)` `int8` × `[knownFromMs, knownToMs)`): future-dated rules trim `validToMs` on current rules without erasing active truth.
- **Intersection ACL & ScopeKey Isolation**: records are readable only when the caller holds every required scope; `DENY` overrides `ALLOW` across nested groups; entity resolution is partitioned by `ScopeKey`.
- **7-Step Autonomous Zero-Approval Consolidation**: AM-Sentry firewall, `originGen <= 1`, speech-act & quantifier guard, Titans/MIRAS surprise-momentum filter, 4-tier nested clock (`invariant` decay-exempt), `slotHmac` write-time conflict resolution, Nous Bayesian provenance-capped promotion (`no_self_attestation`), and MemRL `Q(c)` + Drift Guard auto-demotion.
- **Delete-Only 3-Verb Forgetting**: `mute` (self/room reversible), `retract` (reversible audit trail), `hard_forget` (salted 3-tier HMAC tombstones + synchronous Quarantine-before-Rederive).
- **`scroll-bi/2` Unicode Blind Indexing**: NFC-preserving multilingual tokenization (Latin diacritic fold + intact Korean Hangul syllables/stems + CJK/Thai + phrase bigrams).
- **Frozen Context Capsule Compiler**: deterministic `capsuleHash`, post-ACL boolean `hasMore`, dual-facet IDE separation.
- **`.scrollpack/1.1` Merkle-DAG Export**: 3 profiles (`full_sovereign_backup`, `intra_group_policy`, `public_template` allowlist-only with fail-closed PII/commercial scanner).
- **Async `GraphStore` Port**: storage-agnostic engine with reference `node:sqlite` WAL (`secure_delete = ON`) adapter and ready for PostgreSQL 18 FORCE RLS hosts.
