# YourTask independent installation / Независимая установка

This directory is the complete install kit. It contains an image archive, image ID,
checksums, image-only Compose, configuration example and reverse proxy example.
No checkout, npm, source build, sibling YourSpace/YourWiki/YourDash installation or
registry connection is needed on the target server. Docker Engine and Docker Compose
with `up --wait` are required (Linux amd64 for an image built on amd64).

## Build and transfer / Сборка

On the release builder, from the YourTask checkout:

```sh
scripts/build-install-kit.sh yourtask:2026.12.02 /tmp/yourtask-2026.12.02
# To export an already built/tested image, add --no-build.
tar -C /tmp -czf /tmp/yourtask-2026.12.02.tgz yourtask-2026.12.02
```

Build requires dependency registry/network access, including the repository's
mandatory dependency audit. Keep this archive and IMAGE_ID for rollback. Transfer
through a trusted channel; SHA256SUMS detects corruption, not an untrusted release.

## Configure and start / Первый запуск

Extract the kit into its permanent installation directory. Then:

```sh
./install.sh load
cp .env.example .env
chmod 600 .env
# Edit .env: public HTTPS origin, random secret, identity provider and admin subject.
./install.sh init
./install.sh start
./install.sh status
curl --fail http://127.0.0.1:3000/health
```

Configure TLS at your reverse proxy using yourtask.nginx.conf as a template. The
service binds only loopback. `data/` contains the SQLite database, attachments and
application settings; it must stay writable by container UID 1000. Init changes
only the data directory owner, never recursively changes existing file ownership.

Choose one production identity option:

- `YOURTASK_AUTH_PROVIDER=external`: configure OIDC_ISSUER, OIDC_CLIENT_ID and
  OIDC_CLIENT_SECRET. Standard discovery, code flow, S256 PKCE, RS256 ID token and
  client_secret_basic are supported. Register the exact public callback URL
  `<YOURTASK_PUBLIC_URL>/api/v1/auth/callback`. `sub` is required; email is optional.
  The provider must return signed MFA evidence for administrators (`acr=mfa` or
  `amr` with mfa/otp/totp/hwk/swk). YourSpace claims and email allowlists never grant
  administrator rights. No directory, product API or token exchange is called.
- `YOURTASK_AUTH_PROVIDER=yourspace`: configure YOURTASK_YOURSPACE_ISSUER, YOURTASK_YOURSPACE_CLIENT_ID and
  YOURTASK_YOURSPACE_CLIENT_SECRET. The existing shared directory, roles and account integration remain
  enabled. Register the callback in YourSpace. No YourSpace source files are needed
  on this host; use an already running trusted YourSpace server.

Set `YOURTASK_BOOTSTRAP_ADMIN_SUBJECT` to the intended administrator's exact immutable
subject at the selected issuer. The first matching login must complete MFA; no
first visitor becomes administrator. After successful login remove the bootstrap
setting and recreate the container (`./install.sh start`). The persisted local
administrator role remains. Other visitors receive member roles with existing
server permission checks; configure access profiles/spaces as administrator.
No demo users, development identity stub or test data are enabled in production.

Identities are keyed by issuer + subject, never email. Existing YourSpace accounts,
IDs and permissions are preserved and bound to the initial configured issuer.
Changing a pinned YourSpace issuer fails startup until an explicit reviewed data
migration. Switching to another issuer/provider does not merge accounts by email;
plan an explicit administrator-controlled identity migration to retain those accounts.
Never casually change the issuer, key prefix or secret of an existing installation.

## Existing account migration / Смена провайдера

Before switching from YourSpace (or another issuer) to an external OIDC provider,
stop the application and make a tested offline backup. Verify each person's local
YourTask user ID and their exact new issuer/sub directly with the trusted identity
administrator. Do not match by email, names, first login or subject alone.

The image includes an offline mapping tool; preview one reviewed mapping first:

```sh
./install.sh stop
docker run --rm --entrypoint node -v "$PWD/data:/data" yourtask:2026.12.02 \
  deploy/link-identity.mjs /data/yourtask.db LOCAL_USER_ID https://new-issuer.example.org EXACT_SUBJECT
# Inspect the local user, role, existing bindings and target, then apply:
docker run --rm --entrypoint node -v "$PWD/data:/data" yourtask:2026.12.02 \
  deploy/link-identity.mjs /data/yourtask.db LOCAL_USER_ID https://new-issuer.example.org EXACT_SUBJECT --apply
```

Repeat for all approved mappings before changing `.env` to external OIDC and starting.
The tool keeps IDs, history, local roles and space/access-profile assignments, refuses
binding collisions or deactivated users, revokes the mapped person's sessions and
records an audit event. It retains the old identity binding for a controlled rollback;
retire credentials at the old issuer when migration is final. Always test login and
permissions on a restored copy before changing the live installation.

This tool links local accounts for **external OIDC**. It does not change the pinned
YourSpace issuer or remap the shared directory. A YourSpace issuer/domain change
requires a coordinated directory migration on a restored database; startup refuses
an arbitrary issuer replacement. Never bypass that check by deleting catalog_state.

## Backup and recovery / Копия и восстановление

Keep encrypted off-host backups and the encryption key separately. For a consistent
whole-data offline backup stop writes first. Run the backup utility shipped inside
the image; the host needs only Docker. Replace absolute host paths and image tag:

```sh
./install.sh stop
mkdir -p /srv/yourtask-backups
# UID 1000 must be able to write backup directory and read the private key file.
docker run --rm --entrypoint /app/deploy/backup.sh \
  -v "$PWD/data:/data:ro" -v /srv/yourtask-backups:/backup \
  -v /secure/yourtask.key:/key:ro yourtask:2026.12.02 \
  backup /data /backup/manual.tar.gpg /key
./install.sh start
```

Preserve `.env` (including the session encryption secret), IMAGE_ID and the install
archive securely alongside recovery records, separately from encryption keys.
Test recovery in an isolated directory; `restored-data` must not exist:

```sh
mkdir -p /srv/yourtask-recovery
# The recovery parent must be writable by UID 1000.
docker run --rm --entrypoint /app/deploy/backup.sh \
  -v /srv/yourtask-backups:/backup:ro -v /srv/yourtask-recovery:/recovery \
  -v /secure/yourtask.key:/key:ro yourtask:2026.12.02 \
  restore /backup/manual.tar.gpg /recovery/restored-data /key
```

The utility verifies the encrypted archive, SQLite integrity and attachment checksums.
Stop the application, retain current `data/` for rollback, and move the verified
restored-data directory to `data/` with UID 1000 ownership. Start with the matching
image and saved configuration. Check health, MFA login, permissions, tickets and
attachment downloads. Revoke restored sessions before exposing service. Record
recovery duration; target RTO is four hours. Online automatic backups require the
optional off-host backup mounts/configuration documented in the source deployment guide.

## Upgrade and rollback / Обновление и откат

1. Record the current image ID and keep its kit plus `.env`.
2. Stop writes, create an encrypted backup and test restoration.
3. Load the new kit image (`./install.sh load` in the new kit directory).
4. In the existing installation `.env`, change only YOURTASK_IMAGE to the new
   version. Keep its data directory and production identity configuration.
5. Run `./install.sh start`; startup applies versioned migrations. Check health,
   login, permissions, tickets, history and attachments before reopening writes.
6. If checks fail, stop the new version, retain its data for diagnosis, restore
   the pre-upgrade data backup and saved `.env`, then start the prior image.
   Do not start an old image against a migrated database. Writes after the backup
   require separate reconciliation.

Обычный сервер устанавливает готовый образ без исходников и соседних проектов.
Настройте HTTPS, секрет и доверенный OIDC либо работающий YourSpace. Первого
администратора задают явно по subject; ему обязательна MFA. Храните весь `data/`,
секрет и версию образа, проверяйте восстановление до обновления.

## Installation appearance

Each image contains one palette and one color-mode profile. The default source build is `olive` + `adaptive`. Available build choices are `blue`, `olive`, `orange`, `purple`, `green` and `light`, `dark`, `adaptive`. A locked `light` or `dark` image has no theme selector and ignores saved browser mode preferences. Icons, fonts, animations and semantic status colors are preserved.

For a custom image, build from the reviewed checkout:

```sh
docker build --build-arg YWS_PALETTE=orange --build-arg YWS_COLOR_MODE=dark -t yourtask:VERSION-orange-dark .
```

In this image-only kit, set `YOURTASK_IMAGE=yourtask:VERSION-orange-dark` to that supplied image/tag or digest. Changing runtime `YWS_PALETTE` or `YWS_COLOR_MODE` does not change an existing image. Build/load another image to change the installation appearance; no source checkout is required on the installation host. Existing delivered release tags keep their original appearance.

For source Compose builds, set `YOURTASK_PALETTE` and `YOURTASK_COLOR_MODE` in the build environment/`.env` (generic `YWS_PALETTE` and `YWS_COLOR_MODE` are fallbacks), then rebuild. Inspect `/app/installation-appearance.json` inside the resulting image to confirm its single installed profile.

## Optional on-demand updater

From the running installation directory, run the included setup helper once. Supply the release repository, the independently verified OpenPGP fingerprint and public key file, and the trusted updater image. The updater image may be loaded locally or supplied by registry digest.

```sh
./setup-updater.sh https://github.com/KernelPanica/YourTask.git "$RELEASE_FINGERPRINT" ./release.asc "$UPDATER_IMAGE"
docker compose run --rm updater check
docker compose run --rm updater update
```

Setup reads the deployed image profile and Compose project. It writes the signing configuration and adds a managed section to the installation’s existing `.env`. Run Compose from this directory so it loads the recorded file list, including `updater-image.json`. The update command displays the cumulative changes, requests confirmation, then recreates the active product services. Keep the installation configuration and data when replacing a kit.

Release kits built from image tags `vMAJOR.MINOR.PATCH` receive an OCI version label automatically. For a direct Docker build, pass `--build-arg PRODUCT_VERSION=vMAJOR.MINOR.PATCH`; the signed manifest version must match. Older date-tagged installation kits keep their original behavior and need a reviewed transition to a versioned image before using the updater.

### Manual configuration for existing deployments

The `updater` Compose profile is off by default. A trusted host administrator may opt in after configuring the shared YourWorkspace updater, its signed release repository and trusted signing keyring. It mounts the Docker socket and the complete installation directory: this grants host-level Docker control and access to installation secrets. Never expose it to untrusted users or run it as a background service. Back up the installation before updating.

The updater supports the image-only installation in this directory, targeting yourtask. It requires a matching `io.ecosystem.build-profile` label on both installed and target images and rejects unsupported profiles, settings or migrations. Existing unlabelled images require a separately reviewed manual migration to a labelled release first. Follow the shared SDK updater instructions to create `updater.json` with absolute host paths and a private, pre-provisioned GPG trust directory. Set `compose_files` to the absolute path of `compose.yaml` followed by an absolute path for `compose.override.yaml`; set `project_directory` to the absolute installation directory, and `override_file` to that same override path. Include every target service listed above. Do not copy example configuration over existing secrets or settings.

Example `updater.json` (replace all placeholder values, including the full signing-key fingerprint, and use the exact label on the installed image):

```json
{
  "product": "yourtask",
  "services": ["yourtask"],
  "build_profile": "EXACT_IMAGE_BUILD_PROFILE",
  "repository": "https://github.com/OWNER/REPOSITORY.git",
  "trusted_signers": ["FULL_OPENPGP_FINGERPRINT"],
  "compose_files": [
    "/absolute/path/to/installation/compose.yaml",
    "/absolute/path/to/installation/compose.override.yaml"
  ],
  "project_directory": "/absolute/path/to/installation",
  "override_file": "/absolute/path/to/installation/compose.override.yaml"
}
```

Add these lines to the existing `.env` without replacing its other settings, using the real absolute paths and reviewed image:

```dotenv
UPDATER_PROJECT_DIR=/absolute/path/to/installation
UPDATER_TRUST_DIR=/absolute/path/to/trusted-gnupg
YOURWORKSPACE_UPDATER_IMAGE=ghcr.io/OWNER/yourworkspace-updater:VERSION
```

Create the override only if it does not exist. Use the same `-f` files for all later Compose operations so the selected image remains in effect:

```sh
cd /absolute/path/to/installation
test -e compose.override.yaml || printf '{}\n' > compose.override.yaml
docker compose -f compose.yaml -f compose.override.yaml run --rm updater update
docker compose -f compose.yaml -f compose.override.yaml ps
```

The trust directory must already contain the independently verified release-signing public keys; replace `OWNER` and `VERSION` with the reviewed updater image values. To select a specific signed product release instead of the latest version, append its release tag after `update`. Keep `updater.json` and the override in the installation directory and retain them across kit updates. Do not enable the `updater` profile in `COMPOSE_PROFILES`. The updater only handles the listed services, not unrelated optional profiles.

After setup, `docker compose run --rm updater update` also works from this directory: Compose automatically loads `compose.override.yaml`.

## Integrated identity installation

A maintainer can select the integrated identity bundle when assembling a new install kit: set the product's `YOURTASK_AUTH_MODE`, `YOURDASH_AUTH_MODE`, or `YOURWIKI_AUTH_MODE` to `integrated` and set `INTEGRATED_AUTH_KIT` to a built shared integrated-auth release. The default `external` kit contains no identity image or local identity service. The integrated bundle includes a separate identity database and invitation service for this installation.

Install Docker and Docker Compose on the target. Load the product image, copy the example environment files and configure product-specific settings and HTTPS first. Point a trusted HTTPS reverse proxy for the identity origin to its chosen loopback port; that origin must resolve from browsers and the product container. From the kit directory, run:

```sh
./install-integrated.sh --issuer https://identity.example.org --public-url https://product.example.org --admin-login owner --port 3211
```

The one-shot installer uses the Docker socket only while it runs; Node.js is bundled in its image. A host Node.js 24+ installation may alternatively run `node install-integrated.mjs` with the same arguments. The helper creates and starts the isolated provider, configures its exact OIDC callback, and explicitly binds the generated administrator subject to the product. It writes the initial password to `identity/secrets/bootstrap-password`; protect and back up the identity volumes, keys and installation directory. Complete MFA enrollment before using administrative access. The helper is for a new installation; preserve existing identity data on upgrades. The product continues to use its existing OIDC validation and local authorization.
