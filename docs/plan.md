# Implementation Plan — PropTech Rental Management Platform

> Detailed implementation plan aligned closely with [AGENTS.md](../AGENTS.md) and [docs/spec.md](./spec.md).  
> **Execution rules:** Implement **exactly 1 task** per session, keep `.env.example` updated whenever new environment variables are introduced, run all verification commands for the task before marking it complete `[x]`, and do not introduce technologies outside the spec.

## Progress Overview

| Phase | Main Scope | Tasks | Status |
| :--- | :--- | :---: | :--- |
| **Phase 1** | Monorepo, local infra, Prisma Schema & Migration, Auth (JWT) + RBAC | 4 | In Progress |
| **Phase 2** | Core CRUD (Buildings, Rooms, Contracts, Users) & MinIO Presigned URLs | 4 | Not Started |
| **Phase 3** | Electricity–water meter readings, Idempotent BullMQ invoice scheduler, Pino JSON Logging & Notifications (Telegram/Email) | 3 | Not Started |
| **Phase 4** | Ticket Workflow (State Machine) & complete React/TS Frontend for 3 roles | 5 | Not Started |
| **Phase 5** | DevOps & Operations (Docker Prod, Nginx TLS, Loki+Promtail, Backup/Restore, GitLab CI+Trivy, Terraform, Ansible) | 5 | Not Started |

---

## Phase 1: Monorepo Initialization, Local Infrastructure, Database Schema & Auth/RBAC

### - [x] `P1-T1` — Initialize monorepo structure, `.gitignore`, `.env.example`, and local infrastructure (`docker-compose.dev.yml`)
- **Goal:** Establish the standard monorepo directory structure, prevent committing sensitive files via `.gitignore`, declare sample environment variables, and run the 3 local backing services: PostgreSQL, Redis, and MinIO.
- **Dependencies:** None.
- **Planned files to create/update:**
  - `.gitignore`
  - `.env.example`
  - `docker-compose.dev.yml`
  - `backend/.gitkeep`, `frontend/.gitkeep`
  - `infra/nginx/.gitkeep`, `infra/observability/.gitkeep`, `infra/scripts/.gitkeep`, `infra/terraform/.gitkeep`, `infra/ansible/.gitkeep`
- **Acceptance criteria & verification commands:**
  - `.gitignore` blocks at minimum `.env`, `.env.*` (except `.env.example`), `*.tfstate`, `*.tfstate.backup`, `*.pem`, `*.key`, `id_rsa*`, `node_modules/`, `dist/`.
  - `docker-compose.dev.yml` defines `postgres`, `redis`, and `minio` (with persistent volumes, healthchecks, and settings read from `.env`, with no hardcoded secrets).
  - Verification:
    ```bash
    git check-ignore -v .env infra/terraform/terraform.tfstate server.key node_modules/
    cp .env.example .env
    docker compose -f docker-compose.dev.yml up -d
    docker compose -f docker-compose.dev.yml ps
    docker compose -f docker-compose.dev.yml exec postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"
    docker compose -f docker-compose.dev.yml exec redis redis-cli ping
    curl -f http://localhost:9000/minio/health/live
    ```

### - [x] `P1-T2` — Initialize NestJS Backend skeleton, Env Config, Structured JSON Logging (Pino), and `/api/health`
- **Goal:** Bootstrap the NestJS (TypeScript) application in `backend/`, configure safe environment variable loading, global validation, structured JSON logging with Pino (including `requestId` and an audit helper), and the public `GET /api/health` endpoint.
- **Dependencies:** `P1-T1`.
- **Planned files to create/update:**
  - `backend/package.json`, `backend/tsconfig.json`, `backend/nest-cli.json`, `backend/.eslintrc.js` (or standard NestJS ESLint config)
  - `backend/.env.example`
  - `backend/src/main.ts`
  - `backend/src/app.module.ts`
  - `backend/src/config/env.validation.ts`
  - `backend/src/common/logger/audit-logger.service.ts` (JSON format containing `userId`, `action`, `resource`, `requestId`, `status`)
  - `backend/src/health/health.module.ts`, `backend/src/health/health.controller.ts`
- **Acceptance criteria & verification commands:**
  - All API routes use the `/api` prefix and enable `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`).
  - Log output is pure JSON (Pino), automatically generating/forwarding `x-request-id`.
  - `GET /api/health` returns `200 OK` with service status.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run build
    # Run the server in a separate terminal or background, then verify:
    curl -i http://localhost:3000/api/health
    ```

### - [x] `P1-T3` — Design Prisma Schema (10 tables), initial Migration, and Seed sample accounts
- **Goal:** Implement the complete 10-table PostgreSQL schema from `docs/spec.md` using Prisma ORM, enforce all `UNIQUE` constraints (especially `UNIQUE(contract_id, billing_month)` on `invoices`), generate the initial migration, wire up `PrismaService`, and seed 3 sample accounts (`OWNER`, `MANAGER`, `TENANT`).
- **Dependencies:** `P1-T1`, `P1-T2`.
- **Planned files to create/update:**
  - `backend/prisma/schema.prisma` (10 tables: `users`, `buildings`, `building_managers`, `rooms`, `contracts`, `meter_readings`, `invoices`, `tickets`, `attachments`, `notification_logs` + enums and unique constraints)
  - `backend/prisma/migrations/<timestamp>_init/migration.sql`
  - `backend/prisma/seed.ts`
  - `backend/src/prisma/prisma.module.ts`, `backend/src/prisma/prisma.service.ts`
  - `backend/src/health/health.controller.ts` (add PostgreSQL connectivity check via `SELECT 1`)
  - `backend/package.json` (declare Prisma & seed scripts)
  - `backend/.env.example` (add `DATABASE_URL` and seed variables if needed)
- **Acceptance criteria & verification commands:**
  - Schema matches 100% of columns, data types, FKs, and `UNIQUE` constraints in `docs/spec.md`: `users.email`, `building_managers(building_id, manager_id)`, `rooms(building_id, code)`, `meter_readings(room_id, billing_month)`, `invoices(contract_id, billing_month)`, `attachments.object_key`.
  - `seed.ts` is idempotent (`upsert`), hashes passwords with `bcrypt`, and never hardcodes production secrets.
  - Verification:
    ```bash
    cd backend
    npx prisma validate
    npx prisma migrate dev --name init
    npx prisma db seed
    npm run build
    docker compose -f ../docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\dt"
    docker compose -f ../docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "\d invoices"
    curl -f http://localhost:3000/api/health
    ```

### - [ ] `P1-T4` — Implement Auth (JWT) and RBAC Guards (`OWNER`, `MANAGER`, `TENANT`) + Audit Log
- **Goal:** Implement JWT authentication and RBAC authorization as default global guards; allow only `/api/auth/login` and `/api/health` to be public; implement `/api/auth/register` (RBAC-controlled, disallowing self-registration of `OWNER`) and `/api/auth/me`.
- **Dependencies:** `P1-T3`.
- **Planned files to create/update:**
  - `backend/src/auth/auth.module.ts`, `backend/src/auth/auth.controller.ts`, `backend/src/auth/auth.service.ts`
  - `backend/src/auth/strategies/jwt.strategy.ts`
  - `backend/src/auth/dto/login.dto.ts`, `backend/src/auth/dto/register.dto.ts`
  - `backend/src/common/decorators/public.decorator.ts`, `backend/src/common/decorators/roles.decorator.ts`, `backend/src/common/decorators/current-user.decorator.ts`
  - `backend/src/common/guards/jwt-auth.guard.ts`, `backend/src/common/guards/roles.guard.ts`
  - `backend/src/app.module.ts` (register global `JwtAuthGuard` and `RolesGuard`)
  - `backend/src/auth/auth.service.spec.ts`
  - `backend/.env.example` (add `JWT_SECRET`, `JWT_EXPIRES_IN`)
- **Acceptance criteria & verification commands:**
  - Any endpoint without `@Public()` returns `401` when the JWT is missing or invalid.
  - Any endpoint with `@Roles(...)` returns `403` when the role is unauthorized.
  - `POST /api/auth/register` allows only `OWNER` to create `MANAGER`/`TENANT` and `MANAGER` to create `TENANT`; creating `OWNER` via the register API is forbidden.
  - Emit structured JSON audit logs (`userId`, `action`, `resource`, `requestId`, `status`) on login/register.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # API checks:
    curl -s -X POST http://localhost:3000/api/auth/login -H "Content-Type: application/json" -d '{"email":"owner@example.com","password":"..."}'
    curl -i http://localhost:3000/api/auth/me # expect 401
    curl -i http://localhost:3000/api/auth/me -H "Authorization: Bearer <OWNER_TOKEN>" # expect 200
    curl -i -X POST http://localhost:3000/api/auth/register -H "Authorization: Bearer <TENANT_TOKEN>" -H "Content-Type: application/json" -d '{"email":"t2@example.com","password":"Password123!","fullName":"Tenant 2","role":"TENANT"}' # expect 403
    ```

---

## Phase 2: Core CRUD (Buildings, Rooms, Contracts, Users) & MinIO Presigned URLs

### - [ ] `P2-T1` — Buildings Management, Manager Assignment & Users Module
- **Goal:** Implement building CRUD (`/api/buildings`), utility unit price configuration, assigning/unassigning `MANAGER` accounts to buildings (`/api/buildings/:id/managers`), and user account management (`/api/users`) within proper RBAC boundaries.
- **Dependencies:** `P1-T4`.
- **Planned files to create/update:**
  - `backend/src/buildings/buildings.module.ts`, `buildings.controller.ts`, `buildings.service.ts`
  - `backend/src/buildings/dto/create-building.dto.ts`, `update-building.dto.ts`, `assign-manager.dto.ts`
  - `backend/src/users/users.module.ts`, `users.controller.ts`, `users.service.ts`
  - `backend/src/users/dto/create-user.dto.ts`, `update-user.dto.ts`
  - `backend/src/buildings/buildings.service.spec.ts`
  - `backend/src/app.module.ts`
- **Acceptance criteria & verification commands:**
  - `OWNER`: full CRUD on their own buildings, configure `electricity_unit_price` and `water_unit_price`, assign/remove `MANAGER`, manage `MANAGER`/`TENANT` accounts.
  - `MANAGER`: can only list/view buildings assigned via `building_managers`; cannot delete buildings or modify/delete `OWNER` accounts (returns `403`).
  - `TENANT`: cannot access building/user administration endpoints (returns `403`).
  - Emit JSON audit logs for all create/update/delete/assign-manager actions.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # OWNER creates building & assigns MANAGER -> 201
    curl -i -X POST http://localhost:3000/api/buildings -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"name":"Building A","address":"123 Le Loi","electricityUnitPrice":3500,"waterUnitPrice":20000}'
    curl -i -X POST http://localhost:3000/api/buildings/<BUILDING_ID>/managers -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"managerId":"<MANAGER_ID>"}'
    # MANAGER attempts to delete building -> expect 403
    curl -i -X DELETE http://localhost:3000/api/buildings/<BUILDING_ID> -H "Authorization: Bearer <MANAGER_TOKEN>"
    ```

### - [ ] `P2-T2` — Rooms Management Module (`/api/rooms`) with RBAC Scoping
- **Goal:** Implement room CRUD within buildings, filtering by building and status (`VACANT`, `OCCUPIED`, `MAINTENANCE`), enforcing `UNIQUE(building_id, code)` and scoping data access per role.
- **Dependencies:** `P2-T1`.
- **Planned files to create/update:**
  - `backend/src/rooms/rooms.module.ts`, `rooms.controller.ts`, `rooms.service.ts`
  - `backend/src/rooms/dto/create-room.dto.ts`, `update-room.dto.ts`, `query-rooms.dto.ts`
  - `backend/src/rooms/rooms.service.spec.ts`
  - `backend/src/app.module.ts`
- **Acceptance criteria & verification commands:**
  - `OWNER`: manages all rooms belonging to their buildings.
  - `MANAGER`: CRUD only on rooms in assigned buildings; accessing unassigned buildings returns `403`.
  - `TENANT`: can only `GET` information for the room they currently lease; create/update/delete return `403`.
  - Creating a duplicate room code in the same building returns `409 Conflict`.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    curl -i -X POST http://localhost:3000/api/rooms -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"buildingId":"<BUILDING_ID>","code":"P101","floor":1,"areaSqm":25,"baseRent":4500000}'
    # Resend same buildingId + code "P101" -> expect 409
    curl -i http://localhost:3000/api/rooms -H "Authorization: Bearer <TENANT_TOKEN>"
    ```

### - [ ] `P2-T3` — Lease Contracts Module (`/api/contracts` & `/api/contracts/:id/terminate`)
- **Goal:** Implement lease contract CRUD and contract termination inside PostgreSQL transactions to keep room status (`VACANT` <-> `OCCUPIED`) strictly consistent.
- **Dependencies:** `P2-T2`.
- **Planned files to create/update:**
  - `backend/src/contracts/contracts.module.ts`, `contracts.controller.ts`, `contracts.service.ts`
  - `backend/src/contracts/dto/create-contract.dto.ts`, `update-contract.dto.ts`, `query-contracts.dto.ts`
  - `backend/src/contracts/contracts.service.spec.ts`
  - `backend/src/app.module.ts`
- **Acceptance criteria & verification commands:**
  - Creating an `ACTIVE` contract runs inside `$transaction`: verify the room is `VACANT`, has no other `ACTIVE` contract, create the contract, and update the room status to `OCCUPIED`.
  - `POST /api/contracts/:id/terminate` runs inside `$transaction`: transition contract status to `TERMINATED` and revert room status to `VACANT`.
  - RBAC: `OWNER`/`MANAGER` can only act on buildings within their authority; `TENANT` can only view their own contracts.
  - Emit JSON audit logs for contract creation and termination.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    curl -i -X POST http://localhost:3000/api/contracts -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"roomId":"<ROOM_ID>","tenantId":"<TENANT_ID>","startDate":"2026-01-01","endDate":"2026-12-31","depositAmount":4500000,"monthlyRent":4500000}'
    # Creating a second contract for the same OCCUPIED room -> expect 400/409
    curl -i -X POST http://localhost:3000/api/contracts/<CONTRACT_ID>/terminate -H "Authorization: Bearer <MANAGER_TOKEN>"
    ```

### - [ ] `P2-T4` — File Upload/Download Module via MinIO Presigned URLs (`/api/files/*`)
- **Goal:** Build attachment management (`USER_ID_CARD`, `CONTRACT`, `TICKET`, `PAYMENT_PROOF`) using strictly MinIO Presigned URLs (5-minute expiry), never passing binary payloads through backend request bodies.
- **Dependencies:** `P2-T3`.
- **Planned files to create/update:**
  - `backend/src/files/files.module.ts`, `files.controller.ts`, `files.service.ts`, `minio.service.ts`
  - `backend/src/files/dto/presign-upload.dto.ts`, `confirm-upload.dto.ts`, `query-files.dto.ts`
  - `backend/src/files/files.service.spec.ts`
  - `backend/src/app.module.ts`
  - `backend/.env.example`, `.env.example` (add `MINIO_ENDPOINT`, `MINIO_PUBLIC_URL`, `MINIO_PORT`, `MINIO_USE_SSL`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET`)
- **Acceptance criteria & verification commands:**
  - `POST /api/files/presign-upload`: enforce RBAC by `ownerType`/`ownerId`, validate `mimeType` (`image/jpeg`, `image/png`, `application/pdf`) and `sizeBytes <= 10485760` (10MB); return `uploadUrl` (expires in 300s) and `objectKey`.
  - `POST /api/files/confirm`: verify the object exists in MinIO (`HeadObject`) before persisting metadata in the `attachments` table.
  - `GET /api/files/:id/presign-download`: verify RBAC (unrelated users get `403`), return `downloadUrl` (expires in 300s).
  - `GET /api/files`: list attachment metadata by `ownerType` and `ownerId` (with RBAC enforcement).
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # 1. Request presign-upload -> receive uploadUrl + objectKey
    # 2. Upload directly to MinIO via HTTP PUT:
    curl -i -X PUT "<UPLOAD_URL>" -H "Content-Type: image/png" --data-binary @/tmp/sample.png
    # 3. Call POST /api/files/confirm -> 201
    # 4. Call GET /api/files/<ATTACHMENT_ID>/presign-download -> download with curl -f "<DOWNLOAD_URL>"
    # 5. Send mimeType "application/x-msdownload" or sizeBytes > 10485760 -> expect 400
    # 6. Call presign-download using another TENANT's token -> expect 403
    ```

---

## Phase 3: Electricity–Water Meter Readings, Idempotent Invoice Generation, Logging & Notifications

### - [ ] `P3-T1` — Electricity–Water Meter Readings Module (`/api/meter-readings`)
- **Goal:** Implement recording and querying of monthly (`YYYY-MM`) electricity–water meter readings per room, enforcing current reading >= previous reading and `UNIQUE(room_id, billing_month)`.
- **Dependencies:** `P2-T3`.
- **Planned files to create/update:**
  - `backend/src/meter-readings/meter-readings.module.ts`, `meter-readings.controller.ts`, `meter-readings.service.ts`
  - `backend/src/meter-readings/dto/create-meter-reading.dto.ts`, `query-meter-readings.dto.ts`
  - `backend/src/meter-readings/meter-readings.service.spec.ts`
  - `backend/src/app.module.ts`
- **Acceptance criteria & verification commands:**
  - Validate `billingMonth` matches `^\d{4}-(0[1-9]|1[0-2])$`, `electricCurr >= electricPrev`, and `waterCurr >= waterPrev`.
  - `OWNER`/`MANAGER` can record and view readings within their managed buildings; `TENANT` can only view readings for their own room (`POST` returns `403`).
  - Emit JSON audit logs when recording readings; duplicate `(room_id, billing_month)` returns `409 Conflict`.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    curl -i -X POST http://localhost:3000/api/meter-readings -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"roomId":"<ROOM_ID>","billingMonth":"2026-12","electricPrev":100,"electricCurr":150,"waterPrev":10,"waterCurr":14}'
    # Resend same roomId + billingMonth -> expect 409
    # Send electricCurr < electricPrev -> expect 400
    ```

### - [ ] `P3-T2` — BullMQ Idempotent Invoice Scheduler, Structured JSON Logging & Invoices API
- **Goal:** Set up BullMQ connected to Redis, implement a monthly repeatable job and manual `POST /api/billing/run` endpoint to generate invoices **idempotently** via `UNIQUE(contract_id, billing_month)` + PostgreSQL transactions, along with invoice query and mark-paid APIs.
- **Dependencies:** `P3-T1`.
- **Planned files to create/update:**
  - `backend/src/billing/billing.module.ts`, `billing.controller.ts`, `billing.service.ts`, `billing.processor.ts`, `billing.scheduler.ts`
  - `backend/src/billing/dto/run-billing.dto.ts`
  - `backend/src/invoices/invoices.module.ts`, `invoices.controller.ts`, `invoices.service.ts`
  - `backend/src/invoices/dto/query-invoices.dto.ts`, `mark-paid.dto.ts`
  - `backend/src/billing/billing.processor.spec.ts` (idempotency test: running twice consecutively creates no duplicates and does not crash)
  - `backend/src/app.module.ts`
  - `backend/.env.example`, `.env.example` (add `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `BILLING_CRON`, `DEFAULT_SERVICE_FEE`, `INVOICE_DUE_DAYS`)
- **Acceptance criteria & verification commands:**
  - Exact formula: `total_amount = monthly_rent + (electric_curr - electric_prev) * electricity_unit_price + (water_curr - water_prev) * water_unit_price + service_fee`.
  - Process each `ACTIVE` contract inside `$transaction`, relying on `UNIQUE(contract_id, billing_month)` and handling conflicts (`P2002` / `ON CONFLICT DO NOTHING`) to skip safely on repeated runs.
  - Every job run emits structured JSON logs (Pino) including: `jobId`, `billingMonth`, `createdCount`, `skippedCount`, `failedCount`, `durationMs`.
  - Complete API set: `GET /api/invoices`, `GET /api/invoices/:id`, `PATCH /api/invoices/:id/mark-paid` (with audit log), `POST /api/billing/run` (`OWNER`/`MANAGER`).
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Billing run #1:
    curl -i -X POST http://localhost:3000/api/billing/run -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"billingMonth":"2026-12"}'
    # Billing run #2 for the same month 2026-12:
    curl -i -X POST http://localhost:3000/api/billing/run -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"billingMonth":"2026-12"}'
    # Verify JSON logs show createdCount > 0 on run #1, createdCount = 0 and skippedCount > 0 on run #2; confirm no duplicate rows in DB:
    docker compose -f ../docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT contract_id, billing_month, COUNT(*) FROM invoices GROUP BY contract_id, billing_month HAVING COUNT(*) > 1;"
    ```

### - [ ] `P3-T3` — BullMQ Notification Queue & Worker for Payment Reminders (Telegram & Email SMTP)
- **Goal:** Implement the BullMQ `notifications` queue with retry + exponential backoff to notify tenants on newly created, due-soon, or overdue invoices (`PENDING` -> `OVERDUE`) via Telegram Bot API and Email (SMTP), recording all outcomes in `notification_logs`.
- **Dependencies:** `P3-T2`.
- **Planned files to create/update:**
  - `backend/src/notifications/notifications.module.ts`, `notifications.service.ts`, `notifications.processor.ts`, `notifications.scheduler.ts`
  - `backend/src/notifications/providers/telegram.provider.ts`, `backend/src/notifications/providers/email.provider.ts`
  - `backend/src/notifications/notifications.processor.spec.ts`
  - `backend/src/billing/billing.processor.ts` (enqueue jobs to `notifications` when new invoices are created)
  - `backend/src/app.module.ts`
  - `backend/.env.example`, `.env.example` (add `TELEGRAM_BOT_TOKEN`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `REMINDER_CRON`, `REMINDER_DAYS_BEFORE_DUE`)
- **Acceptance criteria & verification commands:**
  - Configure BullMQ job retry with exponential backoff (`attempts`, `backoff: { type: 'exponential', delay: ... }`).
  - Send Telegram messages when the tenant has a `telegram_chat_id`, and send Email via SMTP (`nodemailer`), without hardcoding tokens or passwords.
  - Record every success/failure attempt in `notification_logs` (`invoice_id`, `channel`, `recipient`, `status`, `error_message`, `sent_at`) and emit Pino JSON logs.
  - Repeatable reminder job automatically transitions past-due `PENDING` invoices to `OVERDUE` and enqueues reminder notifications.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Run billing/run and verify notification_logs has corresponding rows:
    docker compose -f ../docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT invoice_id, channel, status, sent_at FROM notification_logs ORDER BY sent_at DESC LIMIT 10;"
    ```

---

## Phase 4: Ticket Workflow (State Machine) & React/TS Frontend (3 Roles)

### - [ ] `P4-T1` — Backend Ticket Workflow Module (`/api/tickets`, `/api/tickets/:id/status`) with State Machine
- **Goal:** Implement APIs to create, view, and transition issue tickets strictly according to the state machine in `docs/spec.md`, returning HTTP `400` for any invalid transition and enforcing strict RBAC.
- **Dependencies:** `P2-T3`, `P2-T4`.
- **Planned files to create/update:**
  - `backend/src/tickets/tickets.module.ts`, `tickets.controller.ts`, `tickets.service.ts`, `ticket-state-machine.ts`
  - `backend/src/tickets/dto/create-ticket.dto.ts`, `update-ticket-status.dto.ts`, `query-tickets.dto.ts`
  - `backend/src/tickets/tickets.service.spec.ts` (cover all 4 valid transitions + invalid `400` transitions + RBAC `403`)
  - `backend/src/app.module.ts`
- **Acceptance criteria & verification commands:**
  - Only allowed state machine transitions:
    - `OPEN -> IN_PROGRESS` (`MANAGER`/`OWNER`)
    - `IN_PROGRESS -> RESOLVED` (`MANAGER`/`OWNER`)
    - `RESOLVED -> CLOSED` (creating `TENANT` or `MANAGER`/`OWNER`)
    - `RESOLVED -> IN_PROGRESS` (creating `TENANT` reporting unresolved issue, or `MANAGER`/`OWNER`)
  - Any other status transition returns HTTP `400 Bad Request`; unauthorized access/role returns HTTP `403 Forbidden`.
  - Emit JSON audit logs for ticket creation and status changes.
  - Verification:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Test invalid transition OPEN -> CLOSED -> expect HTTP 400
    curl -i -X PATCH http://localhost:3000/api/tickets/<TICKET_ID>/status -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"status":"CLOSED"}'
    # Test valid sequence: OPEN -> IN_PROGRESS -> RESOLVED -> IN_PROGRESS -> RESOLVED -> CLOSED
    ```

### - [ ] `P4-T2` — Initialize Frontend (React + TypeScript + Vite + Tailwind CSS), API Client & Auth/RBAC Routing
- **Goal:** Bootstrap the `frontend/` app using the locked stack (React, TypeScript, Vite, Tailwind CSS), cleanly separating API/data contracts from UI presentation, with a login page and role-based navigation shell for all 3 roles.
- **Dependencies:** `P1-T4`.
- **Planned files to create/update:**
  - `frontend/package.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/tailwind.config.js`, `frontend/postcss.config.js`, `frontend/index.html`
  - `frontend/.env.example` (`VITE_API_BASE_URL`)
  - `frontend/src/types/auth.ts`, `frontend/src/types/models.ts`
  - `frontend/src/api/client.ts`, `frontend/src/api/auth.api.ts`
  - `frontend/src/contexts/AuthContext.tsx`
  - `frontend/src/components/layout/AppLayout.tsx`, `frontend/src/components/auth/ProtectedRoute.tsx`
  - `frontend/src/pages/LoginPage.tsx`, `frontend/src/App.tsx`, `frontend/src/main.tsx`, `frontend/src/index.css`
- **Acceptance criteria & verification commands:**
  - Successfully log in as all 3 roles (`OWNER`, `MANAGER`, `TENANT`), redirect to the appropriate dashboard, and hide/block unauthorized routes.
  - Automatically attach JWT in request headers and handle logout on `401`.
  - Verification:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

### - [ ] `P4-T3` — Frontend — Buildings, Rooms, Contracts, Users & MinIO Presigned URL Upload Component
- **Goal:** Build core management pages for `OWNER`/`MANAGER` and reusable file upload/download components powered directly by MinIO Presigned URLs (ID cards, contracts).
- **Dependencies:** `P2-T4`, `P4-T2`.
- **Planned files to create/update:**
  - `frontend/src/api/buildings.api.ts`, `rooms.api.ts`, `contracts.api.ts`, `users.api.ts`, `files.api.ts`
  - `frontend/src/components/files/PresignedFileUpload.tsx`, `frontend/src/components/files/AttachmentList.tsx`
  - `frontend/src/pages/BuildingsPage.tsx` (building CRUD, utility unit prices, `MANAGER` assignment for `OWNER`)
  - `frontend/src/pages/UsersPage.tsx` (manage `MANAGER`/`TENANT` accounts, configure `telegram_chat_id`)
  - `frontend/src/pages/RoomsPage.tsx` (room CRUD, filter by building/status)
  - `frontend/src/pages/ContractsPage.tsx` (create/terminate contracts, upload/view contract & ID card files)
  - `frontend/src/App.tsx`
- **Acceptance criteria & verification commands:**
  - File upload strictly follows `presign-upload` -> direct HTTP `PUT` to MinIO -> `confirm`; view/download uses `presign-download`; validate allowed types (`jpeg/png/pdf`) and 10MB limit in the UI.
  - UI accurately reflects permissions between `OWNER` and `MANAGER` (e.g., `MANAGER` does not see delete building or `OWNER` management controls).
  - Verification:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

### - [ ] `P4-T4` — Frontend — Meter Readings, Invoices, Manual Billing Run & Revenue Dashboard
- **Goal:** Build interfaces for recording monthly electricity–water meter readings, managing invoices, triggering manual invoice generation (`POST /api/billing/run`), marking invoices paid (`mark-paid`), and viewing a revenue overview for `OWNER`.
- **Dependencies:** `P3-T2`, `P4-T3`.
- **Planned files to create/update:**
  - `frontend/src/api/meter-readings.api.ts`, `frontend/src/api/invoices.api.ts`
  - `frontend/src/pages/DashboardPage.tsx` (revenue overview grouped by `PAID`/`PENDING`/`OVERDUE`, room occupancy rate)
  - `frontend/src/pages/MeterReadingsPage.tsx` (record & query meter readings by building and month `YYYY-MM`)
  - `frontend/src/pages/InvoicesPage.tsx` (invoice list, calculation breakdown, manual billing run, mark `PAID`, view payment proof images)
  - `frontend/src/App.tsx`
- **Acceptance criteria & verification commands:**
  - Clearly display rent, electricity, water, service fee, and total amount breakdowns; support re-running billing without UI errors.
  - Verification:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

### - [ ] `P4-T5` — Frontend — Ticket Workflow UI & Complete Tenant Portal (`TENANT`)
- **Goal:** Complete the issue ticket UI for all 3 roles adhering strictly to the state machine, and build the full `TENANT` portal: view room/contract, view meter readings & invoices, upload ID card/payment proofs, and create/close/reopen tickets.
- **Dependencies:** `P4-T1`, `P4-T4`.
- **Planned files to create/update:**
  - `frontend/src/api/tickets.api.ts`
  - `frontend/src/components/tickets/TicketStatusActions.tsx` (render only valid transitions allowed by the state machine & role)
  - `frontend/src/pages/TicketsPage.tsx` (list, create ticket with issue photos via MinIO, transition status)
  - `frontend/src/pages/tenant/TenantOverviewPage.tsx` (room, contract, upload/view ID card & contract scan)
  - `frontend/src/pages/tenant/TenantInvoicesPage.tsx` (meter reading history, own invoices, upload `PAYMENT_PROOF` images)
  - `frontend/src/App.tsx`
- **Acceptance criteria & verification commands:**
  - Covers all features for all 3 roles per `docs/spec.md`, with no admin screens leaking to `TENANT` accounts.
  - All ticket transition buttons match the backend state machine exactly.
  - Verification:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

---

## Phase 5: DevOps & Operations

### - [ ] `P5-T1` — Multi-stage Dockerfiles, Nginx Reverse Proxy (HTTPS/TLS) & `docker-compose.prod.yml`
- **Goal:** Containerize `backend/` and `frontend/` with multi-stage `Dockerfile`s, configure Nginx as an HTTPS/TLS reverse proxy in front of the stack, and run the production full stack with `docker-compose.prod.yml` over isolated internal networks.
- **Dependencies:** `P4-T5`.
- **Planned files to create/update:**
  - `backend/Dockerfile`, `backend/.dockerignore`
  - `frontend/Dockerfile`, `frontend/.dockerignore`, `frontend/nginx.conf`
  - `infra/nginx/nginx.conf`, `infra/nginx/conf.d/default.conf`, `infra/nginx/generate-self-signed.sh` (generate local test certs, never commit private keys)
  - `docker-compose.prod.yml`
  - `.env.example` (add production domain/TLS/port variables)
- **Acceptance criteria & verification commands:**
  - Multi-stage builds minimize image size; the backend container runs as a non-root user.
  - `docker-compose.prod.yml` separates public (`nginx`) and internal (`postgres`, `redis`, `minio`, `backend`) networks and never exposes PostgreSQL/Redis ports directly to the host.
  - Nginx redirects HTTP -> HTTPS and reliably proxies Frontend, Backend (`/api`), and MinIO presigned URLs.
  - Verification:
    ```bash
    bash infra/nginx/generate-self-signed.sh
    docker compose -f docker-compose.prod.yml config
    docker compose -f docker-compose.prod.yml build
    docker compose -f docker-compose.prod.yml up -d
    docker compose -f docker-compose.prod.yml ps
    curl -kf https://localhost/api/health
    curl -kI https://localhost/
    ```

### - [ ] `P5-T2` — Centralized Observability with Loki + Promtail (Structured JSON Logs)
- **Goal:** Deploy Loki and Promtail to collect container logs across the stack, parsing NestJS/Pino JSON logs so BullMQ billing job logs and user audit logs can be queried quickly.
- **Dependencies:** `P5-T1`.
- **Planned files to create/update:**
  - `infra/observability/loki-config.yml`
  - `infra/observability/promtail-config.yml`
  - `infra/observability/README.md` (sample LogQL queries for billing jobs and audit logs)
  - `docker-compose.prod.yml` (integrate `loki` and `promtail` services)
- **Acceptance criteria & verification commands:**
  - Promtail ingests logs from `backend` (and other containers) and parses JSON fields (`action`, `billingMonth`, `jobId`, `status`, `userId`).
  - Querying the Loki HTTP API returns actual billing job and user action logs.
  - Verification:
    ```bash
    docker compose -f docker-compose.prod.yml up -d loki promtail
    docker compose -f docker-compose.prod.yml exec loki wget -qO- http://localhost:3100/ready
    # After triggering a POST /api/billing/run request, query Loki for JSON logs:
    docker compose -f docker-compose.prod.yml exec loki wget -qO- 'http://localhost:3100/loki/api/v1/query?query={service="backend"}|= "billingMonth"'
    ```

### - [ ] `P5-T3` — PostgreSQL Backup & Restore to MinIO/S3 (Bash Script + Cron + Restore Test)
- **Goal:** Write automated scripts to back up PostgreSQL (`pg_dump` -> `gzip` -> upload to MinIO/S3 -> prune expired backups by retention), provide a Cron schedule template, and write a restore script targeting a clean DB to verify Disaster Recovery (DR).
- **Dependencies:** `P5-T1`.
- **Planned files to create/update:**
  - `infra/scripts/backup-pg.sh`
  - `infra/scripts/restore-pg.sh`
  - `infra/scripts/crontab.example`
  - `infra/scripts/README.md`
  - `.env.example` (add `MINIO_BACKUP_BUCKET`, `BACKUP_RETENTION_DAYS`)
- **Acceptance criteria & verification commands:**
  - Both scripts use `set -euo pipefail` and read all connection details from environment variables (no hardcoded passwords/keys).
  - `backup-pg.sh` produces UTC-timestamped `.sql.gz` archives, uploads them to MinIO, and deletes backups older than `BACKUP_RETENTION_DAYS`.
  - `restore-pg.sh` downloads a specified (or latest) backup from MinIO and restores it cleanly into an empty PostgreSQL database.
  - Verification:
    ```bash
    bash -n infra/scripts/backup-pg.sh
    bash -n infra/scripts/restore-pg.sh
    # Run an actual backup to MinIO:
    ./infra/scripts/backup-pg.sh
    # Create a clean DB and test real restore:
    ./infra/scripts/restore-pg.sh --target-db proptech_restore_test
    docker compose -f docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d proptech_restore_test -c "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name;"
    ```

### - [ ] `P5-T4` — CI/CD Pipeline with GitLab CI and Trivy Security Scan (`.gitlab-ci.yml`)
- **Goal:** Create a pipeline that automates code quality checks, Docker image builds, container vulnerability scanning with Trivy, registry pushes, and safe deployments.
- **Dependencies:** `P5-T1`, `P5-T3`.
- **Planned files to create/update:**
  - `.gitlab-ci.yml`
  - `docs/ci-cd.md` (list of required GitLab CI/CD Variables — without real values)
- **Acceptance criteria & verification commands:**
  - Pipeline includes stages: `lint_test` (Prisma validate, lint, typecheck, unit tests for `backend` & `frontend`), `build` (multi-stage images), `security_scan` (Trivy scanning `HIGH,CRITICAL` vulnerabilities with artifact report), `push`, and `deploy`.
  - Zero hardcoded tokens, passwords, or SSH keys in `.gitlab-ci.yml`.
  - Verification:
    ```bash
    python3 -c "import yaml; yaml.safe_load(open('.gitlab-ci.yml')); print('YAML valid')"
    # Run a local Trivy scan against the built image:
    docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 0 proptech-backend:latest
    ```

### - [ ] `P5-T5` — Infrastructure as Code (Terraform) & Configuration Management (Ansible)
- **Goal:** Complete Terraform configs to provision server and basic networking/firewall, alongside Ansible playbooks for server hardening (user, SSH, UFW, Docker installation, backup cron setup) and production stack deployment.
- **Dependencies:** `P5-T1`, `P5-T2`, `P5-T3`.
- **Planned files to create/update:**
  - `infra/terraform/versions.tf`, `infra/terraform/variables.tf`, `infra/terraform/main.tf`, `infra/terraform/outputs.tf`, `infra/terraform/terraform.tfvars.example`, `infra/terraform/README.md`
  - `infra/ansible/ansible.cfg`, `infra/ansible/inventory.ini.example`, `infra/ansible/group_vars/all.yml.example`
  - `infra/ansible/playbooks/setup-server.yml` (SSH hardening, non-root user, UFW allowing only 22/80/443, install Docker & Compose, configure backup cron)
  - `infra/ansible/playbooks/deploy.yml` (sync config, pull images, launch `docker-compose.prod.yml`, run `prisma migrate deploy`)
  - `infra/ansible/README.md`
- **Acceptance criteria & verification commands:**
  - Terraform follows security best practices (exposes only ports `22`, `80`, `443`; never commits `*.tfstate*` or real secrets).
  - Ansible playbooks are idempotent, use environment variables / Ansible Vault for secrets, and contain no hardcoded passwords.
  - Verification:
    ```bash
    # Validate Terraform (if terraform CLI is installed):
    terraform -chdir=infra/terraform fmt -check
    terraform -chdir=infra/terraform init -backend=false
    terraform -chdir=infra/terraform validate
    # Validate YAML & Ansible playbook syntax:
    python3 -c "import yaml, glob; [yaml.safe_load(open(f)) for f in glob.glob('infra/ansible/**/*.yml', recursive=True)]; print('Ansible YAML valid')"
    ansible-playbook -i infra/ansible/inventory.ini.example --syntax-check infra/ansible/playbooks/setup-server.yml infra/ansible/playbooks/deploy.yml
    ```
