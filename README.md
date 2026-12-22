# PropTech Rental Management Platform

A full-stack PropTech platform for managing chains of rental rooms and serviced apartments — covering buildings, rooms, lease contracts, monthly electricity–water meter readings, idempotent automated invoice generation, issue ticket workflows, direct-to-MinIO file uploads via presigned URLs, RBAC authorization, and Telegram payment reminders.

---

## Architecture & Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Backend** | NestJS (TypeScript), Prisma ORM, PostgreSQL 16, Redis 7, BullMQ, JWT Auth, Pino Structured JSON Logging |
| **Frontend** | React, TypeScript, Vite, Tailwind CSS |
| **Object Storage** | MinIO (S3-compatible) with 5-minute Presigned URLs (no binary payloads through the backend) |
| **Notifications** | BullMQ `notifications` queue (exponential backoff + deduplication) → Telegram Bot API |
| **Reverse Proxy** | Nginx (HTTPS/TLS, HTTP→HTTPS redirect, `/api/` proxy, same-origin MinIO bucket proxy) |
| **Observability** | Loki + Promtail collecting structured JSON logs (audit logs & BullMQ billing jobs) |
| **Backup & DR** | Bash scripts (`pg_dump` + `gzip` → MinIO/S3 with retention & verified restore) + Cron |
| **CI/CD & Security** | GitHub Actions (lint, typecheck, unit tests, multi-stage Docker builds, Trivy vulnerability scan, GHCR push, SSH deploy) |
| **IaC & Config Mgmt** | Terraform (AWS VPC, Security Group `22/80/443`, EC2, EIP) + Ansible (OS/SSH/UFW hardening, Docker, Cron, stack deployment) |

---

## Core Features

- **Role-Based Access Control (3 Roles):**
  - `OWNER`: Full control over owned buildings, utility unit prices, rooms, `MANAGER` assignments, contracts, invoices, tickets, and revenue overview.
  - `MANAGER`: Manage rooms, contracts, meter readings, invoices, and tickets strictly within assigned buildings; manage tenants without access to building deletion or `OWNER` accounts.
  - `TENANT`: Self-service portal to view their own room, contract, meter readings (scoped to contract duration), and invoices; upload ID cards (`USER_ID_CARD`) and payment proofs (`PAYMENT_PROOF`); create, reopen, and close issue tickets.
- **Idempotent Monthly Billing Engine:**
  - Scheduled monthly BullMQ repeatable job (`BILLING_CRON`) and manual trigger (`POST /api/billing/run`).
  - Formula: `total_amount = monthly_rent + (electric_curr - electric_prev) * electricity_unit_price + (water_curr - water_prev) * water_unit_price + service_fee`.
  - Enforced by PostgreSQL `UNIQUE(contract_id, billing_month)` and transactional processing so duplicate runs safely skip existing invoices without errors.
- **Presigned File Storage (MinIO):**
  - Strictly follows `POST /api/files/presign-upload` → direct HTTP `PUT` to MinIO → `POST /api/files/confirm` (`HeadObject` verification + automatic cleanup of rejected uploads) → `GET /api/files/:id/presign-download`.
  - Validates MIME types (`image/jpeg`, `image/png`, `application/pdf`) and max size (10 MB).
- **Ticket State Machine:**
  - Enforces strict transitions (`OPEN → IN_PROGRESS`, `IN_PROGRESS → RESOLVED`, `RESOLVED → CLOSED`, `RESOLVED → IN_PROGRESS`) with role/ownership checks and HTTP `400` on invalid transitions.
- **Payment Reminder Notifications (Telegram):**
  - Sends notifications for newly created, due-soon, and overdue invoices, automatically marks past-due `PENDING` invoices as `OVERDUE`, deduplicates daily reminders, and persists delivery outcomes in `notification_logs`.

---

## Repository Structure

```text
proptech-platform/
├── backend/                     # NestJS API, Prisma schema/migrations, BullMQ workers
├── frontend/                    # React + TypeScript + Vite + Tailwind CSS SPA
├── infra/
│   ├── nginx/                   # Reverse proxy HTTPS/TLS config & self-signed cert script
│   ├── observability/           # Loki + Promtail configs & LogQL query examples
│   ├── scripts/                 # PostgreSQL backup/restore scripts to MinIO + crontab example
│   ├── terraform/               # AWS VPC, Security Group, EC2 & Elastic IP provisioning
│   └── ansible/                 # Server hardening (SSH, UFW, Fail2ban, Docker, Cron) & deploy
├── docs/
│   ├── spec.md                  # Technical specification
│   ├── plan.md                  # Phased implementation plan
│   └── ci-cd.md                 # GitHub Actions secrets, variables & deployment guide
├── .github/workflows/ci-cd.yml  # CI/CD pipeline with Trivy container security scanning
├── docker-compose.dev.yml       # Local backing services (PostgreSQL, Redis, MinIO)
├── docker-compose.prod.yml      # Full production stack (isolated networks + observability)
└── .env.example                 # Environment variable template
```

---

## Local Development Setup

### Prerequisites
- Node.js 22+
- Docker & Docker Compose v2

### 1. Configure Environment Variables

```bash
cp .env.example .env
cp backend/.env.example backend/.env
cp frontend/.env.example frontend/.env
```

Update secrets/passwords in `.env` and `backend/.env` as needed (`JWT_SECRET` must be at least 32 characters).

### 2. Start Local Backing Services (PostgreSQL, Redis, MinIO)

```bash
docker compose -f docker-compose.dev.yml up -d
docker compose -f docker-compose.dev.yml ps
```

### 3. Run Backend (Database Migration, Seed & Dev Server)

```bash
cd backend
npm ci
npx prisma migrate dev
npx prisma db seed
npm run start:dev
```

- API base URL: `http://localhost:3000/api`
- Health check (PostgreSQL + Redis): `http://localhost:3000/api/health`
- Seeded accounts are configured via `SEED_*` variables in `backend/.env`.

### 4. Run Frontend

```bash
cd frontend
npm ci
npm run dev
```

- Frontend URL: `http://localhost:5173`

---

## Testing & Verification

### Backend
```bash
cd backend
npx prisma validate
npm run lint
npm run test
npm run build
```

### Frontend
```bash
cd frontend
npx tsc --noEmit
npm run lint
npm run build
```

### Docker Compose & Scripts
```bash
docker compose -f docker-compose.dev.yml --env-file .env.example config > /dev/null
docker compose -f docker-compose.prod.yml --env-file .env.example config > /dev/null
bash -n infra/scripts/backup-pg.sh infra/scripts/restore-pg.sh infra/nginx/generate-self-signed.sh
```

---

## Production Deployment

1. **Prepare `.env` and TLS certificates:**
   - Copy `.env.example` to `.env` and set strong production secrets (`JWT_SECRET`, `POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `MINIO_*`, `DOMAIN_NAME`, `CORS_ORIGIN`, `MINIO_PUBLIC_URL`, and optional `TELEGRAM_BOT_TOKEN`).
   - Place valid TLS certificates (`fullchain.pem` and `privkey.pem`) in `infra/nginx/certs/`, or generate local test certificates with:
     ```bash
     bash infra/nginx/generate-self-signed.sh
     ```
2. **Build and launch the production stack:**
   ```bash
   docker compose -f docker-compose.prod.yml build
   docker compose -f docker-compose.prod.yml up -d
   docker compose -f docker-compose.prod.yml ps
   ```
   - `nginx` terminates TLS on ports `80`/`443` and proxies `/`, `/api/`, and `/${MINIO_BUCKET}/`.
   - `postgres`, `redis`, `minio`, `loki`, and `promtail` run strictly on the isolated `internal` network with no host ports exposed.
   - `backend` connects to `internal` (data services) and `egress` (outbound Telegram API) with no host ports exposed.
   - `migrate` runs `prisma migrate deploy` automatically before `backend` starts.

---

## API Endpoint Groups

All routes except `POST /api/auth/login` and `GET /api/health` require a valid JWT bearer token and RBAC authorization.

| Group | Endpoints |
| :--- | :--- |
| **Auth & Health** | `POST /api/auth/login`, `POST /api/auth/register`, `GET /api/auth/me`, `GET /api/health` |
| **Users** | `GET /api/users`, `GET /api/users/:id`, `POST /api/users`, `PATCH /api/users/:id`, `DELETE /api/users/:id` |
| **Buildings** | `GET /api/buildings`, `GET /api/buildings/:id`, `POST /api/buildings`, `PATCH /api/buildings/:id`, `DELETE /api/buildings/:id`, `POST /api/buildings/:id/managers`, `DELETE /api/buildings/:id/managers/:managerId` |
| **Rooms** | `GET /api/rooms`, `GET /api/rooms/:id`, `POST /api/rooms`, `PATCH /api/rooms/:id`, `DELETE /api/rooms/:id` |
| **Contracts** | `GET /api/contracts`, `GET /api/contracts/:id`, `POST /api/contracts`, `PATCH /api/contracts/:id`, `DELETE /api/contracts/:id`, `POST /api/contracts/:id/terminate` |
| **Meter Readings** | `GET /api/meter-readings`, `GET /api/meter-readings/:id`, `POST /api/meter-readings` |
| **Billing & Invoices** | `POST /api/billing/run`, `GET /api/invoices`, `GET /api/invoices/:id`, `PATCH /api/invoices/:id/mark-paid` |
| **Tickets** | `GET /api/tickets`, `GET /api/tickets/:id`, `POST /api/tickets`, `PATCH /api/tickets/:id/status` |
| **Files (MinIO)** | `GET /api/files`, `POST /api/files/presign-upload`, `POST /api/files/confirm`, `GET /api/files/:id/presign-download` |

---

## Operations & Documentation

- **Technical Specification:** [docs/spec.md](docs/spec.md)
- **Implementation Plan:** [docs/plan.md](docs/plan.md)
- **CI/CD & Trivy Security Scanning:** [docs/ci-cd.md](docs/ci-cd.md)
- **Centralized Logging (Loki + Promtail):** [infra/observability/README.md](infra/observability/README.md)
- **PostgreSQL Backup & Disaster Recovery:** [infra/scripts/README.md](infra/scripts/README.md)
- **Infrastructure Provisioning (Terraform):** [infra/terraform/README.md](infra/terraform/README.md)
- **Server Hardening & Deployment (Ansible):** [infra/ansible/README.md](infra/ansible/README.md)

---

## Security Notes

- Never commit `.env`, `*.tfstate*`, SSH keys, or TLS private keys (`infra/nginx/certs/`).
- All configuration and credentials are loaded from environment variables (or Ansible Vault / GitHub Secrets in production).
- The backend Docker image runs as a non-root user (`node`) on a minimal Alpine runtime stage.
