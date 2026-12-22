# Centralized Observability (Loki + Promtail)

This directory contains the production logging configuration for `docker-compose.prod.yml`:

- **`loki-config.yml`**: Single-binary Loki `3.3.0` using local filesystem + `tsdb` (`v13`), `allow_structured_metadata: true`, and `14-day` (`336h`) retention managed by the compactor.
- **`promtail-config.yml`**: Promtail `3.3.0` using Docker service discovery (`docker_sd_configs`) over `/var/run/docker.sock` (read-only), strictly scoped to containers with label `com.docker.compose.project=proptech-prod`.

Neither `loki` (port `3100`) nor `promtail` (port `9080`) exposes ports to the host. Both run solely on the `internal` Docker network.

## Label & Metadata Design

- **Indexed labels (low cardinality):**
  - `service` (from `com.docker.compose.service`, e.g. `backend`, `nginx`, `postgres`, `redis`, `minio`, `frontend`)
  - `compose_project` (`proptech-prod`)
  - `container` (container name without leading `/`)
  - `stream` (`stdout` / `stderr`)
  - `level` (backend Pino log level: `info`, `warn`, `error`, etc.)
  - `logType` (backend structured log category: `audit`, `billing_job`, `billing_contract_skipped`, `billing_contract_failed`, `notification_job`, `notification_reminder_scan`)
- **Structured metadata (high cardinality, attached without inflating label index):**
  - Backend: `action`, `resource`, `status`, `userId`, `requestId`, `jobId`, `billingMonth`, `createdCount`, `skippedCount`, `failedCount`, `durationMs`, `source`
  - Nginx: `method`, `uri`, `status`, `requestId`, `upstreamStatus`, `requestTime`

Promtail persists read offsets in the `promtail_prod_positions` named volume (`/positions/positions.yaml`) to prevent duplicate ingestion on container restarts. Loki persists chunks, WAL, TSDB index, and compactor state in `loki_prod_data` (`/loki`).

## Health & Readiness Checks

```bash
# Check Loki readiness
docker compose -f docker-compose.prod.yml exec loki wget -qO- http://localhost:3100/ready

# Check Promtail readiness
docker compose -f docker-compose.prod.yml exec promtail wget -qO- http://localhost:9080/ready

# Verify discovered labels in Loki
docker compose -f docker-compose.prod.yml exec loki wget -qO- http://localhost:3100/loki/api/v1/labels

# Inspect Loki & Promtail logs for connection/parse issues
docker compose -f docker-compose.prod.yml logs --tail=50 loki promtail
```

> **Note:** If you run `docker-compose.prod.yml` with a non-default env file (instead of root `.env`), pass `--env-file <path>` before `-f` or after `docker compose`.

## Sample LogQL Queries

### 1. BullMQ Billing Jobs (`logType="billing_job"`)

All completed billing scheduler runs:

```logql
{service="backend", logType="billing_job"}
```

Same query using JSON parsing (works with both indexed labels and raw JSON payloads):

```logql
{service="backend"} | json | logType="billing_job"
```

Text-match `billingMonth` across backend logs:

```logql
{service="backend"} |= "billingMonth"
```

Filter by a specific `billingMonth` and `jobId` via structured metadata:

```logql
{service="backend", logType="billing_job"} | billingMonth="2026-12" | jobId="1"
```

Show billing runs that had failures or slow execution (using parsed JSON metrics):

```logql
{service="backend", logType="billing_job"} | json | failedCount > 0 or durationMs > 1000
```

Quick fields view (`billingMonth`, `jobId`, `createdCount`, `skippedCount`, `failedCount`, `durationMs`):

```logql
{service="backend", logType="billing_job"} | json | line_format "month={{.billingMonth}} job={{.jobId}} created={{.createdCount}} skipped={{.skippedCount}} failed={{.failedCount}} ms={{.durationMs}}"
```

### 2. User Audit Logs (`logType="audit"`)

All user audit events:

```logql
{service="backend", logType="audit"}
```

Using JSON parser:

```logql
{service="backend"} | json | logType="audit"
```

Filter by `userId`, `action`, `resource`, `requestId`, or `status`:

```logql
{service="backend", logType="audit"} | action="auth.login" | status="SUCCESS"
{service="backend", logType="audit"} | status="FAILURE" or status="DENIED"
{service="backend", logType="audit"} | userId="<USER_UUID>" | resource="invoices"
{service="backend"} | requestId="<REQUEST_ID>"
```

### 3. Error & Warning Logs

```logql
{service="backend", level=~"error|warn"}
```

### 4. Backend & Nginx Correlation by `requestId`

```logql
{service=~"backend|nginx"} | requestId="<REQUEST_ID>"
```

### 5. Querying Loki HTTP API Directly

> **Loki 3.x Note:** Log stream queries use `/loki/api/v1/query_range` (default last 1h). `/loki/api/v1/query` returns `400 Bad Request` for log stream selectors and is intended for metric queries (e.g. `count_over_time(...)`).

```bash
# Billing job logs (line filter)
docker compose -f docker-compose.prod.yml exec loki wget -qO- 'http://localhost:3100/loki/api/v1/query_range?query=%7Bservice%3D%22backend%22%7D%20%7C%3D%20%22billingMonth%22'

# Audit logs (JSON parsed)
docker compose -f docker-compose.prod.yml exec loki wget -qO- 'http://localhost:3100/loki/api/v1/query_range?query=%7Bservice%3D%22backend%22%7D%20%7C%20json%20%7C%20logType%3D%22audit%22'

# Billing job logs filtered by structured metadata
docker compose -f docker-compose.prod.yml exec loki wget -qO- 'http://localhost:3100/loki/api/v1/query_range?query=%7Bservice%3D%22backend%22%2ClogType%3D%22billing_job%22%7D%20%7C%20billingMonth%3D%222026-12%22'

# Recent errors and warnings in backend
docker compose -f docker-compose.prod.yml exec loki wget -qO- 'http://localhost:3100/loki/api/v1/query_range?query=%7Bservice%3D%22backend%22%2Clevel%3D~%22error%7Cwarn%22%7D&limit=20'
```
