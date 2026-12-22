# CI/CD Pipeline Guide (GitHub Actions + Trivy)

This document describes the CI/CD workflow defined in [`.github/workflows/ci-cd.yml`](../.github/workflows/ci-cd.yml), all required GitHub Secrets & Variables (with **no real secrets**), Trivy vulnerability scanning policy, and production deployment/rollback procedures.

## 1. Pipeline Architecture

The workflow executes 5 sequential stages:

```text
lint_test  ──►  build  ──►  security_scan (Trivy)  ──►  push (GHCR)  ──►  deploy (production)
```

| Stage | Jobs | Purpose |
| :--- | :--- | :--- |
| **`lint_test`** | `backend_lint_test`, `frontend_lint_test`, `infra_scripts_check` | Validate Prisma schema & generate client, lint, typecheck, unit tests, build `backend` & `frontend`, and run `bash -n` syntax checks on `infra/scripts/*.sh` and `infra/nginx/generate-self-signed.sh`. |
| **`build`** | `build_images` | Build multi-stage Docker images matching `backend/Dockerfile` (`runner`, `migrator`) and `frontend/Dockerfile` (`runner` with `VITE_API_BASE_URL`). Export `.tar` image artifacts tagged with the short commit SHA (`${GITHUB_SHA::7}`) for scanning **before** pushing (`retention-days: 1`). |
| **`security_scan`** | `security_scan` matrix (`backend`, `migrator`, `frontend`) | Scan the exact built `.tar` images with **Trivy** (`aquasec/trivy`) for `HIGH,CRITICAL` vulnerabilities. Upload both table (`trivy-*.txt`) and JSON (`trivy-*.json`) reports as artifacts (`if: always()`, `retention-days: 30`). |
| **`push`** | `push_images` | Log in to GitHub Container Registry (`ghcr.io`) via `--password-stdin` using `GITHUB_TOKEN`, load the verified images, and push the immutable short-SHA tag (plus the Git tag name on `v*` releases and `latest` on the default branch or release tags). |
| **`deploy`** | `deploy_production` | Targets GitHub Environment `production` with `concurrency: { group: production, cancel-in-progress: false }`. Uses hardened SSH (`StrictHostKeyChecking=yes`), runs a pre-deploy PostgreSQL backup via `infra/scripts/backup-pg.sh`, pulls new images, runs `prisma migrate deploy` via the `migrate` service, runs `docker compose -f docker-compose.prod.yml up -d --no-build`, and verifies `/api/health`. |

### Execution Rules

| Trigger | `lint_test` | `build` | `security_scan` | `push` | `deploy` |
| :--- | :---: | :---: | :---: | :---: | :---: |
| Pull Request (`main`) | Auto | Auto | Auto | Skipped | Skipped |
| Push to Default Branch (`main`) | Auto | Auto | Auto | Auto | Runs (approval gate via Environment) |
| Release Tag (`v*`) | Auto | Auto | Auto | Auto | Runs (approval gate via Environment) |
| Manual (`workflow_dispatch`) | Auto | Auto | Auto | Default branch / tag only | Default branch / tag only |

> **Manual approval gate:** In **GitHub Repository → Settings → Environments → `production`**, enable **Required reviewers** so `deploy_production` pauses for human approval before modifying production.

### Container Images Produced

All GHCR image names are automatically lowercased (`ghcr.io/<owner>/<repo>/...`).

| Service | Dockerfile & Target | Registry Image Path | Tags Pushed |
| :--- | :--- | :--- | :--- |
| Backend API & Worker | `backend/Dockerfile` (`runner`) | `ghcr.io/<owner>/<repo>/backend` | `<short_sha>`, `latest` (default branch/tag), `<tag>` (tag only) |
| Prisma Migrator | `backend/Dockerfile` (`migrator`) | `ghcr.io/<owner>/<repo>/migrator` | `<short_sha>`, `latest` (default branch/tag), `<tag>` (tag only) |
| Frontend Web App | `frontend/Dockerfile` (`runner`) | `ghcr.io/<owner>/<repo>/frontend` | `<short_sha>`, `latest` (default branch/tag), `<tag>` (tag only) |

---

## 2. GitHub Secrets & Variables

Configure these in **GitHub Repository → Settings → Environments → `production`** (recommended for production secrets) or **Settings → Secrets and variables → Actions**. Never commit real values into the repository.

### Automatically Provided by GitHub (no setup required)

| Context / Secret | Description |
| :--- | :--- |
| `github.actor` | GitHub username triggering the workflow (used for `ghcr.io` login). |
| `secrets.GITHUB_TOKEN` | Ephemeral scoped token (`packages: write` on `push_images`, `packages: read` on `deploy_production`). Passed strictly via `--password-stdin`. |
| `github.sha` | Commit SHA sliced to 7 characters (`${GITHUB_SHA::7}`) for immutable image tags. |
| `github.repository` | `<owner>/<repo>` path used to build GHCR image names (lowercased in workflow). |

### Custom Secrets (required for `deploy_production`)

| Secret | Required | Scope | Description |
| :--- | :---: | :--- | :--- |
| `SSH_PRIVATE_KEY` | Yes | Environment `production` | Private SSH key for the dedicated non-root deploy user on the production server. Written with mode `600` during deploy and removed in `if: always()`. |
| `SSH_KNOWN_HOSTS` | Yes | Environment `production` | Pinned host key entry from `ssh-keyscan -p <port> <host>` to enforce `StrictHostKeyChecking=yes`. |
| `DEPLOY_HOST` | Yes | Environment `production` (Secret or Variable) | Production server hostname or IP address. |
| `DEPLOY_USER` | Yes | Environment `production` (Secret or Variable) | Non-root deployment SSH username on the server. |
| `DEPLOY_PATH` | Yes | Environment `production` (Secret or Variable) | Absolute path to the deployment directory containing `docker-compose.prod.yml`, `.env`, and `infra/scripts/backup-pg.sh`. |
| `DEPLOY_REGISTRY_USER` | No | Environment `production` | Optional username for a dedicated read-only PAT (`read:packages`) to pull private GHCR images. Defaults to `github.actor`. |
| `DEPLOY_REGISTRY_PASSWORD` | No | Environment `production` | Optional read-only PAT (`read:packages`) passed via `--password-stdin`. Defaults to `secrets.GITHUB_TOKEN`. |

### Optional Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `SSH_PORT` | `22` | Custom SSH port if hardened off port 22. |
| `VITE_API_BASE_URL` | `/api` | Build-time API base URL passed to `frontend/Dockerfile` (`--build-arg`). |
| `HEALTHCHECK_URL` | `https://127.0.0.1/api/health` | URL checked on the production server after deployment. |
| `HEALTHCHECK_INSECURE` | `false` | Set to `true` only when verifying against a self-signed certificate during staging tests. |
| `TRIVY_IMAGE` | `aquasec/trivy:latest` | Trivy container image used in `security_scan` (can be pinned to a specific version/digest). |
| `TRIVY_SEVERITY` | `HIGH,CRITICAL` | Comma-separated vulnerability severities scanned by Trivy. |
| `TRIVY_EXIT_CODE` | `1` | Exit code when matching vulnerabilities are found (`1` blocks `push` and `deploy`; `0` reports only). |
| `TRIVY_IGNORE_UNFIXED` | `false` | When `true`, passes `--ignore-unfixed` to skip CVEs that have no upstream fix yet. |

> **Compose image tag overrides:** `docker-compose.prod.yml` supports `BACKEND_IMAGE`, `MIGRATOR_IMAGE`, and `FRONTEND_IMAGE` with local fallbacks (`proptech-backend:latest`, `proptech-backend-migrator:latest`, `proptech-frontend:latest`). The `deploy_production` job sets these automatically for each release and saves them to `.current-images.env` (keeping the prior release in `.previous-images.env`).

---

## 3. Trivy Security Scan Policy

- **Default fail policy:** `TRIVY_EXIT_CODE=1` with `TRIVY_SEVERITY=HIGH,CRITICAL`. Any `HIGH` or `CRITICAL` finding blocks `push_images` and `deploy_production`.
- **Audit artifacts:** Both `reports/trivy-<target>.txt` (human-readable table) and `reports/trivy-<target>.json` (machine-readable) are uploaded with `if: always()` and retained for **30 days**.
- **Handling findings:**
  1. Download the `trivy-report-<target>` artifact from the failed workflow run and inspect the CVE ID, package name, installed version, and `FixedVersion`.
  2. **OS package vulnerability:** Rebuild with the latest patched base image (`node:22-alpine` / `nginx` on a supported Alpine branch) or run `apk upgrade --no-cache` in the Dockerfile if needed.
  3. **Application dependency vulnerability:** Upgrade the affected npm package in `backend/` or `frontend/`, regenerate `package-lock.json`, re-run tests, and open a PR.
  4. **Unfixed upstream CVE / accepted risk:** Add only the specific CVE ID with a documented justification and review date to a root `.trivyignore` file (automatically picked up by `.github/workflows/ci-cd.yml` when present). Avoid setting `TRIVY_EXIT_CODE=0` globally on `main`.

### Running Trivy Locally

```bash
# Build production images locally (if not already built)
docker compose -f docker-compose.prod.yml build migrate backend frontend

# Scan backend, migrator, and frontend (report-only locally)
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 0 proptech-backend:latest

docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 0 proptech-backend-migrator:latest

docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 0 proptech-frontend:latest
```

To fail locally just like CI:

```bash
docker run --rm -v /var/run/docker.sock:/var/run/docker.sock \
  aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 1 proptech-backend:latest
```

---

## 4. Production Deployment & Rollback

### What `deploy_production` Does

1. Validates required secrets/variables and sets up `~/.ssh/id_deploy` (`600`) and `~/.ssh/known_hosts` (`644`).
2. Logs in to `ghcr.io` on the server via `docker login --password-stdin`.
3. If `postgres` and `minio` are already running, runs a pre-deploy backup:
   ```bash
   ./infra/scripts/backup-pg.sh --compose-file docker-compose.prod.yml --env-file .env
   ```
   (A failing backup aborts deployment before pulling images or modifying the database.)
4. Saves the previous `.current-images.env` to `.previous-images.env`.
5. Pulls the immutable release images (`migrate`, `backend`, `frontend`).
6. Runs `docker compose --env-file .env -f docker-compose.prod.yml run --rm migrate` to apply Prisma migrations before replacing `backend`.
7. Runs `docker compose --env-file .env -f docker-compose.prod.yml up -d --no-build`.
8. Records the deployed tags in `.current-images.env`.
9. Polls `HEALTHCHECK_URL` (default `https://127.0.0.1/api/health`) for up to 60 seconds and fails the job if unhealthy.
10. Logs out of `ghcr.io` and deletes temporary SSH key files in `if: always()`.

### Rollback Procedure

#### Case A: Application rollback (schema is backwards-compatible)

1. SSH into the production server and move to `$DEPLOY_PATH`.
2. Inspect the previous image tags saved in `.previous-images.env`:
   ```bash
   cat .previous-images.env
   ```
3. Redeploy the previous immutable tags (no rebuild required):
   ```bash
   set -a && source .previous-images.env && set +a
   docker compose --env-file .env -f docker-compose.prod.yml pull backend frontend
   docker compose --env-file .env -f docker-compose.prod.yml up -d --no-build backend frontend nginx
   ```
4. Verify health:
   ```bash
   curl -fsS https://127.0.0.1/api/health
   ```
5. Alternatively, export any previously pushed `<short_sha>` or `v*` tag in `BACKEND_IMAGE`, `MIGRATOR_IMAGE`, and `FRONTEND_IMAGE`.

#### Case B: Full rollback including database restore (breaking migration)

1. Stop `backend` immediately to prevent new writes:
   ```bash
   docker compose --env-file .env -f docker-compose.prod.yml stop backend
   ```
2. Restore the pre-deploy backup created by `backup-pg.sh` (see [`infra/scripts/README.md`](../infra/scripts/README.md) for details):
   ```bash
   ./infra/scripts/restore-pg.sh \
     --compose-file docker-compose.prod.yml \
     --env-file .env \
     --target-db "$POSTGRES_DB" \
     --backup-file <pre_deploy_backup_filename>.sql.gz \
     --force
   ```
   *(If `--backup-file` is omitted, `restore-pg.sh` selects the latest `.sql.gz` archive in `MINIO_BACKUP_BUCKET`.)*
3. Restore the previous application images from `.previous-images.env` and restart the stack:
   ```bash
   set -a && source .previous-images.env && set +a
   docker compose --env-file .env -f docker-compose.prod.yml up -d --no-build backend frontend nginx
   ```
4. Verify `GET /api/health` and inspect `backend` logs before closing the incident.
