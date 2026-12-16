# Release variants

Every image runs YourTask only. Standalone and space-dependant use the integrated database and sessions. Full-workspace uses PostgreSQL and Redis, including Redis caching. Configure the corresponding database URL and Redis session URL using this product's deployment guide. Separate databases, credentials and Redis key spaces are required for each product.

- standalone supports external OIDC or the separate integrated-auth kit.
- space-dependant configures the product for YourSpace identity.
- full-workspace configures the product for YourSpace identity and includes the integration manifest. Configure the URLs, credentials, permissions, and optional adapters required by the other services.

YourSpace is itself the identity provider. Its three presets describe the intended surrounding deployment.

Each image includes its contract at /opt/yourworkspace/release-variant.json and an OCI variant label. Review this contract before deployment. For the existing product compose file, apply the matching overlay and set YWS_IMAGE_REF to the immutable image digest, then run Docker Compose with --no-build. Preserve the existing environment, volumes, secrets and database. Do not expect any variant to start other products inside its own container.

GitHub Actions publishes one immutable tag per commit and variant, plus a moving variant tag. The GitHub release includes an image digest manifest and these Compose overlays. The pipeline publishes artifacts only, and the installation updater still requires review and confirmation before updating a server.

For a fresh ecosystem, download full-workspace.compose.yaml, full-workspace.env.example and INSTALL.md from the same GitHub release. The product in this release is pinned by digest. Set explicit digests for the other three products before deploying. Follow INSTALL.md for database initialization, keys, YourSpace registration and HTTPS. The file full-workspace.product.compose.yaml is the single-product overlay for an existing installation. Preserve your volumes, credentials, storage drivers and backups on upgrades.

## Standalone sign-in choice

The operator chooses the identity provider at installation. The existing .env file is the source for credentials; the standalone overlay exposes YOURTASK_AUTH_PROVIDER for selection. Set YOURTASK_AUTH_PROVIDER to external for external OIDC and configure YOURTASK_OIDC_ISSUER, YOURTASK_OIDC_CLIENT_ID and YOURTASK_OIDC_CLIENT_SECRET. To connect YourSpace, set YOURTASK_AUTH_PROVIDER to yourspace and configure YOURTASK_YOURSPACE_ISSUER, YOURTASK_YOURSPACE_CLIENT_ID and YOURTASK_YOURSPACE_CLIENT_SECRET. For the separate integrated identity service, keep YOURTASK_AUTH_PROVIDER=external and point the external OIDC settings to its HTTPS issuer.

The integrated identity service is a separate optional sidecar. Build or obtain the integrated-auth installation kit described in the product standalone installation guide and run its installer for a new installation. It creates its own identity database, registers the product callback and writes the issuer and client settings. Selecting an issuer does not start the sidecar or transfer accounts from another provider. Preserve existing identity data on upgrades.

Merge deploy/standalone/compose.yaml with deploy/release-variants/standalone.compose.yaml, set YWS_IMAGE_REF to the immutable standalone image digest and pass --no-build. Use the .env file supplied to Compose for interpolation. Review the expanded configuration with docker compose config before starting the service. Secrets belong in the established environment or mounted secret files, not in this overlay.
