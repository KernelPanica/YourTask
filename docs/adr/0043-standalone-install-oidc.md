# ADR 0043: Independent install kit and external OIDC

Status: accepted implementation of the standalone installation plan.

YourTask can be distributed as a versioned Docker image archive with an image-only
Compose file and configuration/run/recovery instructions. The target host needs no
source tree or sibling products. The builder retains the existing dependency audit.
The runtime keeps SQLite, attachments and application settings in a single data mount.
Versioned migrations apply at startup; rollback restores the pre-upgrade data backup
and matching image, never an old image against a migrated database (R-3.1, R-3.6).

`YOURTASK_AUTH_PROVIDER=yourspace` preserves the shared directory and custom product
integration. `external` uses only standard OIDC discovery, code exchange and JWKS
with RS256 signatures, issuer/audience/nonce/expiration validation and S256 PKCE.
External sign-in never requires the YourSpace directory, role claim, products endpoint
or token exchange. Userinfo is not required: sub is mandatory, email optional.
External provider credentials use YOURTASK*OIDC*\_; existing YOURSPACE\_\_ remains
compatible. HTTPS and production stub/test-data prohibitions remain in force.

Migration 0043 adds issuer/sub identity bindings referencing the existing user ID.
YourSpace's initial issuer is pinned in catalog_state before any catalog writes;
legacy subjects are bound without changing IDs, memberships, profiles or rights.
Changing a pinned issuer fails startup and requires an explicit reviewed migration.
External users have no YourSpace subject. Equal subject strings at different issuers
or equal emails cannot silently link accounts. Switching identity providers does not
perform automatic account migration. Returning external users retain local rights;
external yourspace_role and email allowlists cannot grant administrators (R-3.2).

YOURTASK_BOOTSTRAP_ADMIN_SUBJECT selects the initial local administrator at the
configured issuer. Promotion requires signed MFA evidence. There is no first-user
promotion. Remove the setting after setup; the local role persists. Administrative
sessions continue to require MFA and existing server authorization remains unchanged.
YourSpace roles remain authoritative in shared-directory mode (R-0.4, R-2.1, R-2.2).

Verification covers no-network external callback/session creation, issuer/subject
separation, email/role spoofing, retained rights, bootstrap MFA, and existing YourSpace
OIDC/auth/catalog tests. The standalone kit is built and exercised from a clean
source-free directory with a production configuration.

Login destinations use the canonical SDK `safeLoginReturn` helper and the shared
`isTaskLoginScreen` client-route policy in both provider modes. Anonymous protected
navigation and explicit login links retain the complete product path, encoded query
filters and fragment. An authenticated visitor to `/login?returnTo=...` returns to
that screen immediately. Paths outside the product route map, API/dev/login paths,
external URLs, control characters, malformed escapes and traversal segments fall
back to `/`. Destinations are validated when starting login, retrying an expired
bound flow or MFA, and completing the callback; long valid filters are preserved
up to the SDK's 4096-character limit without truncation. Redirect selection never
grants screen access: existing session, MFA, CSRF, role and API permission checks
continue to apply.

OIDC signing keys retain their five-minute cache. The canonical SDK
`withSigningKeyRefresh` helper selects exactly one eligible RSA signing key;
an unknown nonempty `kid` triggers one fresh, uncached read of the trusted issuer's
discovered JWKS endpoint. A persistently unknown or ambiguous key fails closed.
Refreshing keys never skips the RS256 signature, configured issuer/client,
expiration, nonce or subject checks. Compact-token/header shapes and audience
element types are validated, while optional `typ` remains compatible with existing
providers. Synthetic normal-callback tests cover rotation in YourSpace and external
OIDC modes (including identities without email), persistent unknown and ambiguous
keys, forged signatures and invalid claims; failures create no session and preserve
previously authenticated sessions. Live Microsoft tenant rotation was not tested.
