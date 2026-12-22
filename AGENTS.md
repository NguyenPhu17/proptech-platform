# AGENTS.md

## 1. Project Overview
A PropTech platform for managing chains of rental rooms and serviced apartments: building and room management, lease contracts, electricity–water meter readings, automated idempotent invoice generation, issue tracking (ticket workflow), file uploads via MinIO presigned URLs, RBAC authorization, and payment reminder notifications.

## 2. Locked Tech Stack
- **Structure:** Monorepo consisting of `backend/`, `frontend/`, `infra/`, and `docs/`.
- **Backend:** NestJS (TypeScript), Prisma ORM, PostgreSQL, Redis, BullMQ, JWT Auth, Structured JSON Logging (Pino).
- **Frontend:** React, TypeScript, Vite, Tailwind CSS.
- **Object Storage:** MinIO (S3-compatible), with upload/download via Presigned URLs.
- **Notifications:** Telegram Bot API and Email (SMTP).
- **DevOps:** Docker, Docker Compose, Nginx (HTTPS/TLS), Loki + Promtail, Bash scripts + Cron (Backup/DR to MinIO/S3), GitLab CI + Trivy, Terraform, Ansible.

## 3. Mandatory Rules for AI Agents
1. **Stay strictly within task scope:** Complete only 1 task from `docs/plan.md` per session. Do not refactor unrelated modules or add features outside `docs/spec.md`.
2. **Security & configuration:** Never hardcode passwords, API keys, JWT secrets, MinIO keys, SMTP credentials, or Telegram tokens. Read all configuration from environment variables and keep `.env.example` updated.
3. **Never commit sensitive files:** Ensure `.gitignore` blocks `.env`, `*.tfstate`, `*.tfstate.backup`, SSH/TLS private keys, and `node_modules/`.
4. **Data integrity & storage:**
   - All invoice generation workflows must be **idempotent**, enforced via a PostgreSQL `UNIQUE` constraint combined with transactions.
   - Never pass image/document binaries through backend API request bodies; always use MinIO Presigned URLs.
5. **Structured logging:** Emit structured JSON logs (Pino) for every BullMQ job (especially the billing scheduler) and critical user actions (`userId`, `action`, `resource`, `requestId`, `status`).
6. **Clean code:** Avoid redundant inline comments; use clear, self-explanatory function and variable names. Keep UI presentation separated from API/data contracts.
7. **Verify before finishing a task:** Always run the relevant build/typecheck/lint/test commands, `docker compose` checks, or scripts and report the results clearly.

## 4. Working Conventions
- Declare any new environment variable in the corresponding `.env.example` file.
- Every database schema change must be delivered via a Prisma migration; never modify data or schema manually.
- Attach explicit authentication (`JWT`) and authorization (`RBAC`) guards to every new API endpoint, except explicitly public endpoints (`/api/auth/login`, `/api/health`).
- Mark the task checkbox (`- [x]`) in `docs/plan.md` once all acceptance criteria and verification commands pass.
