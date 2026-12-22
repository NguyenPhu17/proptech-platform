# Technical Specification — PropTech Rental Management Platform

## 1. Overall Architecture
```text
proptech-platform/
├── backend/              # NestJS API + BullMQ worker
├── frontend/             # React + TypeScript + Vite
├── infra/
│   ├── nginx/            # Reverse proxy + HTTPS/TLS config
│   ├── observability/    # Loki + Promtail configs
│   ├── scripts/          # Backup & Restore PostgreSQL -> MinIO/S3 (Bash + Cron)
│   ├── terraform/        # Provision server & network
│   └── ansible/          # Server hardening, Docker, firewall, deploy
├── docs/
│   ├── spec.md
│   └── plan.md
├── .github/workflows/ci-cd.yml  # Build, test, Trivy scan, deploy
├── docker-compose.dev.yml
├── docker-compose.prod.yml
└── AGENTS.md
```

## 2. RBAC Permissions (3 Roles)
| Role | Role Code | Key Permissions |
| :--- | :--- | :--- |
| Owner | `OWNER` | Full control over buildings, rooms, `MANAGER` accounts, utility unit price configuration, revenue reports, and all invoices/tickets. |
| Manager | `MANAGER` | Manage rooms within assigned buildings, create/terminate contracts, record electricity–water meter readings, trigger/track invoices, and handle issue tickets. Cannot delete buildings or manage `OWNER` accounts. |
| Tenant | `TENANT` | View only their own room, contract, electricity–water meter readings, and invoices; upload ID card (CCCD) images and payment proofs; create and track issue tickets for their own room. |

## 3. PostgreSQL Data Schema (Core Schema)

- `users`: `id`, `email` (unique), `password_hash`, `full_name`, `phone`, `telegram_chat_id`, `role` (`OWNER` | `MANAGER` | `TENANT`), `is_active`, `created_at`
- `buildings`: `id`, `name`, `address`, `owner_id` (FK -> `users`), `electricity_unit_price`, `water_unit_price`, `created_at`
- `building_managers`: `building_id` (FK), `manager_id` (FK), `UNIQUE(building_id, manager_id)`
- `rooms`: `id`, `building_id` (FK), `code` (unique per building), `floor`, `area_sqm`, `base_rent`, `status` (`VACANT` | `OCCUPIED` | `MAINTENANCE`)
- `contracts`: `id`, `room_id` (FK), `tenant_id` (FK -> `users`), `start_date`, `end_date`, `deposit_amount`, `monthly_rent`, `status` (`ACTIVE` | `TERMINATED` | `EXPIRED`), `created_at`
- `meter_readings`: `id`, `room_id` (FK), `billing_month` (`YYYY-MM`), `electric_prev`, `electric_curr`, `water_prev`, `water_curr`, `recorded_by` (FK -> `users`), `recorded_at`, `UNIQUE(room_id, billing_month)`
- `invoices`: `id`, `contract_id` (FK), `room_id` (FK), `billing_month` (`YYYY-MM`), `rent_amount`, `electric_amount`, `water_amount`, `service_fee`, `total_amount`, `due_date`, `status` (`PENDING` | `PAID` | `OVERDUE` | `CANCELLED`), `created_at`, `paid_at`, `UNIQUE(contract_id, billing_month)`
- `tickets`: `id`, `room_id` (FK), `created_by` (FK -> `users`), `assigned_to` (FK -> `users`, nullable), `title`, `description`, `priority` (`LOW` | `MEDIUM` | `HIGH`), `status` (`OPEN` | `IN_PROGRESS` | `RESOLVED` | `CLOSED`), `created_at`, `updated_at`
- `attachments`: `id`, `owner_type` (`USER_ID_CARD` | `CONTRACT` | `TICKET` | `PAYMENT_PROOF`), `owner_id`, `bucket`, `object_key` (unique), `mime_type`, `size_bytes`, `uploaded_by` (FK -> `users`), `created_at`
- `notification_logs`: `id`, `invoice_id` (FK), `channel` (`EMAIL` | `TELEGRAM`), `recipient`, `status` (`SENT` | `FAILED`), `error_message`, `sent_at`

## 4. Core Business Workflows Specification

### 4.1. Idempotent Invoice Generation Scheduler (BullMQ + PostgreSQL)
- **Trigger:** Monthly recurring BullMQ repeatable job, plus a manual endpoint for `OWNER`/`MANAGER` to re-trigger when needed.
- **Formula:** `total_amount = monthly_rent + (electric_curr - electric_prev) * electricity_unit_price + (water_curr - water_prev) * water_unit_price + service_fee`.
- **Duplicate prevention:**
  1. Must enforce the `UNIQUE(contract_id, billing_month)` constraint on the `invoices` table.
  2. Process each `ACTIVE` contract inside a transaction, checking for existence or using `ON CONFLICT DO NOTHING` / catching unique conflict errors to skip safely.
  3. Running the job twice consecutively for the same `billing_month` must not create duplicate records and must not crash the worker.
- **Observability:** Emit JSON logs for every run containing `jobId`, `billingMonth`, `createdCount`, `skippedCount`, `failedCount`, and `durationMs`.

### 4.2. File Upload & Download via MinIO Presigned URLs
- `POST /api/files/presign-upload`: Verify RBAC, validate `ownerType`, `mimeType` (`image/jpeg`, `image/png`, `application/pdf`), and `sizeBytes` (max 10MB). Return `uploadUrl` (5-minute expiry) and `objectKey`.
- Frontend uploads directly to MinIO via HTTP `PUT`.
- `POST /api/files/confirm`: Backend saves metadata (`object_key`, `owner_type`, `owner_id`, `bucket`) into the `attachments` table.
- `GET /api/files/:id/presign-download`: Verify RBAC to ensure the user is authorized to view the file, then return `downloadUrl` (5-minute expiry).

### 4.3. Ticket Workflow (Issue Tracking)
- Valid state machine transitions:
  - `OPEN` -> `IN_PROGRESS` (by `MANAGER`/`OWNER`)
  - `IN_PROGRESS` -> `RESOLVED` (by `MANAGER`/`OWNER`)
  - `RESOLVED` -> `CLOSED` (by the `TENANT` who created the ticket, or `MANAGER`/`OWNER`)
  - `RESOLVED` -> `IN_PROGRESS` (when the tenant reports the issue is not yet resolved)
- Any invalid state transition must return HTTP `400`.

### 4.4. Payment Reminder Notifications (Telegram)
- When a new invoice is created, or is due soon / overdue (`PENDING` or `OVERDUE`), push a job into the BullMQ `notifications` queue.
- The worker sends notifications via Telegram Bot API (if the user has a `telegram_chat_id`).
- Enable retry with exponential backoff and persist results in `notification_logs`.

## 5. Primary API Endpoint Groups
- **Auth & Health:** `POST /api/auth/login`, `POST /api/auth/register`, `GET /api/auth/me`, `GET /api/health`
- **Buildings & Rooms:** CRUD `/api/buildings`, `/api/buildings/:id/managers`, `/api/rooms`
- **Contracts & Meters:** CRUD `/api/contracts`, `POST /api/contracts/:id/terminate`, `GET/POST /api/meter-readings`
- **Invoices & Jobs:** `GET /api/invoices`, `GET /api/invoices/:id`, `PATCH /api/invoices/:id/mark-paid`, `POST /api/billing/run`
- **Tickets:** `GET/POST /api/tickets`, `PATCH /api/tickets/:id/status`
- **Files (MinIO):** `POST /api/files/presign-upload`, `POST /api/files/confirm`, `GET /api/files/:id/presign-download`

## 6. DevOps & Operations Requirements
1. **Containerization:** Multi-stage `Dockerfile` for `backend/` and `frontend/`. `docker-compose.dev.yml` runs local services (`postgres`, `redis`, `minio`); `docker-compose.prod.yml` runs the full stack over isolated internal Docker networks.
2. **Reverse Proxy:** Nginx sits in front of Frontend/Backend/MinIO with HTTPS/TLS configured.
3. **Centralized Logging:** Loki + Promtail collect container logs (specifically filterable for BullMQ billing job JSON logs and user audit logs).
4. **Backup & DR:** `infra/scripts/backup-pg.sh` dumps PostgreSQL (`pg_dump`), compresses with `gzip`, uploads to MinIO/S3, applies retention policies, and schedules via Cron. Accompanied by `infra/scripts/restore-pg.sh` to verify restoration into a clean DB.
5. **CI/CD & Security Scan:** `.github/workflows/ci-cd.yml` (GitHub Actions) runs lint/test, builds Docker images, scans images for vulnerabilities with **Trivy**, pushes to GitHub Container Registry (`ghcr.io`), and deploys.
6. **IaC & Config Management:** `infra/terraform/` provisions server/networking; `infra/ansible/` configures the server (user, UFW firewall, Docker installation, stack deployment).
