# Implementation Plan — PropTech Rental Management Platform

> Tài liệu kế hoạch triển khai chi tiết bám sát [AGENTS.md](../AGENTS.md) và [docs/spec.md](./spec.md).  
> **Nguyên tắc thực thi:** Mỗi phiên làm việc chỉ triển khai **đúng 1 task**, cập nhật đầy đủ `.env.example` khi phát sinh biến môi trường mới, chạy toàn bộ lệnh kiểm chứng của task trước khi đánh dấu hoàn thành `[x]`, và không tự ý thêm công nghệ ngoài spec.

## Tổng quan tiến độ

| Phase | Nội dung chính | Số Task | Trạng thái |
| :--- | :--- | :---: | :--- |
| **Phase 1** | Monorepo, hạ tầng local, Prisma Schema & Migration, Auth (JWT) + RBAC | 4 | Chưa bắt đầu |
| **Phase 2** | Core CRUD (Tòa nhà, Phòng, Hợp đồng, Người dùng) & MinIO Presigned URL | 4 | Chưa bắt đầu |
| **Phase 3** | Chốt điện–nước, BullMQ Scheduler sinh hóa đơn idempotent, Pino JSON Logging & Thông báo (Telegram/Email) | 3 | Chưa bắt đầu |
| **Phase 4** | Ticket Workflow (State Machine) & Frontend React/TS hoàn chỉnh cho 3 role | 5 | Chưa bắt đầu |
| **Phase 5** | DevOps & Vận hành (Docker Prod, Nginx TLS, Loki+Promtail, Backup/Restore, GitLab CI+Trivy, Terraform, Ansible) | 5 | Chưa bắt đầu |

---

## Phase 1: Khởi tạo Monorepo, Hạ tầng Local, Database Schema & Auth/RBAC

### - [ ] `P1-T1` — Khởi tạo cấu trúc monorepo, `.gitignore`, `.env.example` và hạ tầng local (`docker-compose.dev.yml`)
- **Mục tiêu:** Thiết lập khung thư mục chuẩn monorepo, chặn commit tệp nhạy cảm qua `.gitignore`, khai báo biến môi trường mẫu và chạy được 3 dịch vụ nền local gồm PostgreSQL, Redis và MinIO.
- **Phụ thuộc:** Không có.
- **Danh sách file dự kiến tạo/sửa:**
  - `.gitignore`
  - `.env.example`
  - `docker-compose.dev.yml`
  - `backend/.gitkeep`, `frontend/.gitkeep`
  - `infra/nginx/.gitkeep`, `infra/observability/.gitkeep`, `infra/scripts/.gitkeep`, `infra/terraform/.gitkeep`, `infra/ansible/.gitkeep`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - `.gitignore` chặn tối thiểu `.env`, `.env.*` (trừ `.env.example`), `*.tfstate`, `*.tfstate.backup`, `*.pem`, `*.key`, `id_rsa*`, `node_modules/`, `dist/`.
  - `docker-compose.dev.yml` định nghĩa `postgres`, `redis`, `minio` (kèm volume bền vững, healthcheck và đọc thông số từ `.env`, không hardcode secret).
  - Kiểm chứng:
    ```bash
    git check-ignore -v .env infra/terraform/terraform.tfstate server.key node_modules/
    cp .env.example .env
    docker compose -f docker-compose.dev.yml up -d
    docker compose -f docker-compose.dev.yml ps
    docker compose -f docker-compose.dev.yml exec postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB"
    docker compose -f docker-compose.dev.yml exec redis redis-cli ping
    curl -f http://localhost:9000/minio/health/live
    ```

### - [ ] `P1-T2` — Khởi tạo NestJS Backend skeleton, Env Config, Structured JSON Logging (Pino) và `/api/health`
- **Mục tiêu:** Khởi tạo ứng dụng NestJS (TypeScript) trong `backend/`, cấu hình đọc biến môi trường an toàn, global validation, structured JSON logging bằng Pino (có `requestId` và audit helper), và endpoint public `GET /api/health`.
- **Phụ thuộc:** `P1-T1`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/package.json`, `backend/tsconfig.json`, `backend/nest-cli.json`, `backend/.eslintrc.js` (hoặc cấu hình ESLint chuẩn NestJS)
  - `backend/.env.example`
  - `backend/src/main.ts`
  - `backend/src/app.module.ts`
  - `backend/src/config/env.validation.ts`
  - `backend/src/common/logger/audit-logger.service.ts` (format JSON gồm `userId`, `action`, `resource`, `requestId`, `status`)
  - `backend/src/health/health.module.ts`, `backend/src/health/health.controller.ts`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Mọi API có prefix `/api`, bật `ValidationPipe` (`whitelist: true`, `forbidNonWhitelisted: true`, `transform: true`).
  - Log đầu ra là JSON thuần (Pino), tự sinh/chuyển tiếp `x-request-id`.
  - `GET /api/health` trả `200 OK` kèm trạng thái dịch vụ.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run build
    # Chạy server ở terminal riêng hoặc nền, sau đó kiểm tra:
    curl -i http://localhost:3000/api/health
    ```

### - [ ] `P1-T3` — Thiết kế Prisma Schema (10 bảng), Migration đầu tiên và Seed tài khoản mẫu
- **Mục tiêu:** Xây dựng đầy đủ lược đồ PostgreSQL 10 bảng theo `docs/spec.md` bằng Prisma ORM, bảo đảm toàn bộ ràng buộc `UNIQUE` (đặc biệt `UNIQUE(contract_id, billing_month)` trên `invoices`), tạo migration đầu tiên, kết nối `PrismaService` và seed 3 tài khoản mẫu (`OWNER`, `MANAGER`, `TENANT`).
- **Phụ thuộc:** `P1-T1`, `P1-T2`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/prisma/schema.prisma` (10 bảng: `users`, `buildings`, `building_managers`, `rooms`, `contracts`, `meter_readings`, `invoices`, `tickets`, `attachments`, `notification_logs` + các enum và unique constraints)
  - `backend/prisma/migrations/<timestamp>_init/migration.sql`
  - `backend/prisma/seed.ts`
  - `backend/src/prisma/prisma.module.ts`, `backend/src/prisma/prisma.service.ts`
  - `backend/src/health/health.controller.ts` (bổ sung kiểm tra kết nối PostgreSQL qua `SELECT 1`)
  - `backend/package.json` (khai báo script Prisma & seed)
  - `backend/.env.example` (bổ sung `DATABASE_URL` và biến seed nếu cần)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Schema khớp 100% các cột, kiểu dữ liệu, FK và ràng buộc `UNIQUE` trong `docs/spec.md`: `users.email`, `building_managers(building_id, manager_id)`, `rooms(building_id, code)`, `meter_readings(room_id, billing_month)`, `invoices(contract_id, billing_month)`, `attachments.object_key`.
  - `seed.ts` chạy idempotent (`upsert`), mật khẩu hash bằng `bcrypt`, không hardcode secret production.
  - Kiểm chứng:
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

### - [ ] `P1-T4` — Xây dựng Auth (JWT) và RBAC Guards (`OWNER`, `MANAGER`, `TENANT`) + Audit Log
- **Mục tiêu:** Triển khai xác thực JWT và phân quyền RBAC làm guard mặc định toàn ứng dụng; chỉ cho phép public `/api/auth/login` và `/api/health`; triển khai `/api/auth/register` (có kiểm soát RBAC, không cho tự đăng ký `OWNER`) và `/api/auth/me`.
- **Phụ thuộc:** `P1-T3`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/auth/auth.module.ts`, `backend/src/auth/auth.controller.ts`, `backend/src/auth/auth.service.ts`
  - `backend/src/auth/strategies/jwt.strategy.ts`
  - `backend/src/auth/dto/login.dto.ts`, `backend/src/auth/dto/register.dto.ts`
  - `backend/src/common/decorators/public.decorator.ts`, `backend/src/common/decorators/roles.decorator.ts`, `backend/src/common/decorators/current-user.decorator.ts`
  - `backend/src/common/guards/jwt-auth.guard.ts`, `backend/src/common/guards/roles.guard.ts`
  - `backend/src/app.module.ts` (đăng ký global `JwtAuthGuard` và `RolesGuard`)
  - `backend/src/auth/auth.service.spec.ts`
  - `backend/.env.example` (bổ sung `JWT_SECRET`, `JWT_EXPIRES_IN`)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Endpoint không gắn `@Public()` trả `401` khi thiếu/sai JWT.
  - Endpoint gắn `@Roles(...)` trả `403` khi sai role.
  - `POST /api/auth/register` chỉ cho `OWNER` tạo `MANAGER`/`TENANT` và `MANAGER` tạo `TENANT`; không cho phép tạo `OWNER` qua API register.
  - Ghi structured JSON audit log (`userId`, `action`, `resource`, `requestId`, `status`) khi login/register.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Kiểm thử API:
    curl -s -X POST http://localhost:3000/api/auth/login -H "Content-Type: application/json" -d '{"email":"owner@example.com","password":"..."}'
    curl -i http://localhost:3000/api/auth/me # kỳ vọng 401
    curl -i http://localhost:3000/api/auth/me -H "Authorization: Bearer <OWNER_TOKEN>" # kỳ vọng 200
    curl -i -X POST http://localhost:3000/api/auth/register -H "Authorization: Bearer <TENANT_TOKEN>" -H "Content-Type: application/json" -d '{"email":"t2@example.com","password":"Password123!","fullName":"Tenant 2","role":"TENANT"}' # kỳ vọng 403
    ```

---

## Phase 2: Core CRUD (Tòa nhà, Phòng, Hợp đồng, Người dùng) & MinIO Presigned URL

### - [ ] `P2-T1` — Module Quản lý Tòa nhà, Gán Quản lý & Tài khoản Người dùng
- **Mục tiêu:** Triển khai CRUD tòa nhà (`/api/buildings`), cấu hình đơn giá điện–nước, gán/gỡ `MANAGER` cho tòa nhà (`/api/buildings/:id/managers`), và quản lý tài khoản người dùng (`/api/users`) đúng phạm vi RBAC.
- **Phụ thuộc:** `P1-T4`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/buildings/buildings.module.ts`, `buildings.controller.ts`, `buildings.service.ts`
  - `backend/src/buildings/dto/create-building.dto.ts`, `update-building.dto.ts`, `assign-manager.dto.ts`
  - `backend/src/users/users.module.ts`, `users.controller.ts`, `users.service.ts`
  - `backend/src/users/dto/create-user.dto.ts`, `update-user.dto.ts`
  - `backend/src/buildings/buildings.service.spec.ts`
  - `backend/src/app.module.ts`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - `OWNER`: toàn quyền CRUD tòa nhà của mình, cấu hình `electricity_unit_price`, `water_unit_price`, gán/gỡ `MANAGER`, quản lý tài khoản `MANAGER`/`TENANT`.
  - `MANAGER`: chỉ xem danh sách/chi tiết tòa nhà được gán trong `building_managers`; không được xóa tòa nhà hoặc sửa/xóa tài khoản `OWNER` (trả `403`).
  - `TENANT`: không có quyền truy cập endpoint quản trị tòa nhà/người dùng (trả `403`).
  - Ghi JSON audit log cho mọi thao tác tạo/sửa/xóa/gán manager.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # OWNER tạo tòa nhà & gán MANAGER -> 201
    curl -i -X POST http://localhost:3000/api/buildings -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"name":"Tòa A","address":"123 Lê Lợi","electricityUnitPrice":3500,"waterUnitPrice":20000}'
    curl -i -X POST http://localhost:3000/api/buildings/<BUILDING_ID>/managers -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"managerId":"<MANAGER_ID>"}'
    # MANAGER xóa tòa nhà -> kỳ vọng 403
    curl -i -X DELETE http://localhost:3000/api/buildings/<BUILDING_ID> -H "Authorization: Bearer <MANAGER_TOKEN>"
    ```

### - [ ] `P2-T2` — Module Quản lý Phòng (`/api/rooms`) theo phạm vi RBAC
- **Mục tiêu:** Triển khai CRUD phòng thuộc tòa nhà, lọc theo tòa nhà và trạng thái (`VACANT`, `OCCUPIED`, `MAINTENANCE`), kiểm tra ràng buộc `UNIQUE(building_id, code)` và giới hạn phạm vi dữ liệu theo từng role.
- **Phụ thuộc:** `P2-T1`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/rooms/rooms.module.ts`, `rooms.controller.ts`, `rooms.service.ts`
  - `backend/src/rooms/dto/create-room.dto.ts`, `update-room.dto.ts`, `query-rooms.dto.ts`
  - `backend/src/rooms/rooms.service.spec.ts`
  - `backend/src/app.module.ts`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - `OWNER`: quản lý toàn bộ phòng thuộc các tòa nhà của mình.
  - `MANAGER`: chỉ CRUD phòng thuộc tòa nhà được gán; truy cập tòa nhà chưa được gán trả `403`.
  - `TENANT`: chỉ `GET` được thông tin phòng mình đang có hợp đồng thuê; không được tạo/sửa/xóa (`403`).
  - Tạo trùng mã phòng trong cùng tòa nhà trả `409 Conflict`.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    curl -i -X POST http://localhost:3000/api/rooms -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"buildingId":"<BUILDING_ID>","code":"P101","floor":1,"areaSqm":25,"baseRent":4500000}'
    # Gửi lại cùng buildingId + code "P101" -> kỳ vọng 409
    curl -i http://localhost:3000/api/rooms -H "Authorization: Bearer <TENANT_TOKEN>"
    ```

### - [ ] `P2-T3` — Module Quản lý Hợp đồng thuê (`/api/contracts` & `/api/contracts/:id/terminate`)
- **Mục tiêu:** Triển khai CRUD hợp đồng thuê và kết thúc hợp đồng trong transaction PostgreSQL để đồng bộ nhất quán trạng thái phòng (`VACANT` <-> `OCCUPIED`).
- **Phụ thuộc:** `P2-T2`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/contracts/contracts.module.ts`, `contracts.controller.ts`, `contracts.service.ts`
  - `backend/src/contracts/dto/create-contract.dto.ts`, `update-contract.dto.ts`, `query-contracts.dto.ts`
  - `backend/src/contracts/contracts.service.spec.ts`
  - `backend/src/app.module.ts`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Tạo hợp đồng `ACTIVE` chạy trong `$transaction`: xác nhận phòng đang `VACANT`, không có hợp đồng `ACTIVE` khác, tạo hợp đồng và chuyển phòng sang `OCCUPIED`.
  - `POST /api/contracts/:id/terminate` chạy trong `$transaction`: đổi hợp đồng sang `TERMINATED` và chuyển phòng về `VACANT`.
  - RBAC: `OWNER`/`MANAGER` chỉ thao tác trên tòa nhà thuộc quyền; `TENANT` chỉ xem hợp đồng của chính mình.
  - Audit log JSON ghi nhận thao tác lập/kết thúc hợp đồng.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    curl -i -X POST http://localhost:3000/api/contracts -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"roomId":"<ROOM_ID>","tenantId":"<TENANT_ID>","startDate":"2026-01-01","endDate":"2026-12-31","depositAmount":4500000,"monthlyRent":4500000}'
    # Tạo hợp đồng thứ 2 cho cùng phòng đang OCCUPIED -> kỳ vọng 400/409
    curl -i -X POST http://localhost:3000/api/contracts/<CONTRACT_ID>/terminate -H "Authorization: Bearer <MANAGER_TOKEN>"
    ```

### - [ ] `P2-T4` — Module Upload/Download tệp qua MinIO Presigned URL (`/api/files/*`)
- **Mục tiêu:** Xây dựng module quản lý tệp đính kèm (`USER_ID_CARD`, `CONTRACT`, `TICKET`, `PAYMENT_PROOF`) sử dụng hoàn toàn Presigned URL của MinIO (hết hạn 5 phút), tuyệt đối không truyền binary qua body backend.
- **Phụ thuộc:** `P2-T3`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/files/files.module.ts`, `files.controller.ts`, `files.service.ts`, `minio.service.ts`
  - `backend/src/files/dto/presign-upload.dto.ts`, `confirm-upload.dto.ts`, `query-files.dto.ts`
  - `backend/src/files/files.service.spec.ts`
  - `backend/src/app.module.ts`
  - `backend/.env.example`, `.env.example` (khai báo `MINIO_ENDPOINT`, `MINIO_PUBLIC_URL`, `MINIO_PORT`, `MINIO_USE_SSL`, `MINIO_ACCESS_KEY`, `MINIO_SECRET_KEY`, `MINIO_BUCKET`)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - `POST /api/files/presign-upload`: kiểm tra RBAC theo `ownerType`/`ownerId`, validate `mimeType` (`image/jpeg`, `image/png`, `application/pdf`) và `sizeBytes <= 10485760` (10MB); trả `uploadUrl` (hết hạn 300 giây) và `objectKey`.
  - `POST /api/files/confirm`: xác minh object đã tồn tại trên MinIO (`HeadObject`) rồi mới ghi metadata vào bảng `attachments`.
  - `GET /api/files/:id/presign-download`: kiểm tra RBAC (người không liên quan bị `403`), trả `downloadUrl` (hết hạn 300 giây).
  - `GET /api/files`: liệt kê metadata attachments theo `ownerType` và `ownerId` (có kiểm tra RBAC).
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # 1. Xin presign-upload -> nhận uploadUrl + objectKey
    # 2. Upload trực tiếp lên MinIO bằng HTTP PUT:
    curl -i -X PUT "<UPLOAD_URL>" -H "Content-Type: image/png" --data-binary @/tmp/sample.png
    # 3. Gọi POST /api/files/confirm -> 201
    # 4. Gọi GET /api/files/<ATTACHMENT_ID>/presign-download -> tải lại bằng curl -f "<DOWNLOAD_URL>"
    # 5. Gửi mimeType "application/x-msdownload" hoặc sizeBytes > 10485760 -> kỳ vọng 400
    # 6. Dùng token TENANT khác gọi presign-download -> kỳ vọng 403
    ```

---

## Phase 3: Chốt chỉ số Điện–Nước, Sinh Hóa đơn Idempotent, Logging & Thông báo

### - [ ] `P3-T1` — Module Chốt chỉ số Điện–Nước (`/api/meter-readings`)
- **Mục tiêu:** Triển khai ghi nhận và tra cứu chỉ số điện–nước theo phòng và tháng (`YYYY-MM`), bảo đảm hợp lệ chỉ số mới >= chỉ số cũ và ràng buộc `UNIQUE(room_id, billing_month)`.
- **Phụ thuộc:** `P2-T3`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/meter-readings/meter-readings.module.ts`, `meter-readings.controller.ts`, `meter-readings.service.ts`
  - `backend/src/meter-readings/dto/create-meter-reading.dto.ts`, `query-meter-readings.dto.ts`
  - `backend/src/meter-readings/meter-readings.service.spec.ts`
  - `backend/src/app.module.ts`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Validate `billingMonth` khớp regex `^\d{4}-(0[1-9]|1[0-2])$`, `electricCurr >= electricPrev`, `waterCurr >= waterPrev`.
  - `OWNER`/`MANAGER` được chốt và xem chỉ số thuộc phạm vi tòa nhà quản lý; `TENANT` chỉ xem chỉ số phòng mình đang thuê (`POST` trả `403`).
  - Ghi audit log JSON khi chốt chỉ số; chốt trùng `(room_id, billing_month)` trả `409 Conflict`.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    curl -i -X POST http://localhost:3000/api/meter-readings -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"roomId":"<ROOM_ID>","billingMonth":"2026-12","electricPrev":100,"electricCurr":150,"waterPrev":10,"waterCurr":14}'
    # Gửi lại cùng roomId + billingMonth -> kỳ vọng 409
    # Gửi electricCurr < electricPrev -> kỳ vọng 400
    ```

### - [ ] `P3-T2` — BullMQ Scheduler sinh hóa đơn Idempotent, Structured JSON Logging & API Hóa đơn
- **Mục tiêu:** Thiết lập BullMQ kết nối Redis, triển khai repeatable job hằng tháng và endpoint thủ công `POST /api/billing/run` sinh hóa đơn **idempotent** bằng `UNIQUE(contract_id, billing_month)` + PostgreSQL transaction, kèm các API tra cứu và đánh dấu thanh toán hóa đơn.
- **Phụ thuộc:** `P3-T1`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/billing/billing.module.ts`, `billing.controller.ts`, `billing.service.ts`, `billing.processor.ts`, `billing.scheduler.ts`
  - `backend/src/billing/dto/run-billing.dto.ts`
  - `backend/src/invoices/invoices.module.ts`, `invoices.controller.ts`, `invoices.service.ts`
  - `backend/src/invoices/dto/query-invoices.dto.ts`, `mark-paid.dto.ts`
  - `backend/src/billing/billing.processor.spec.ts` (test idempotency: chạy 2 lần liên tiếp không sinh trùng, không crash)
  - `backend/src/app.module.ts`
  - `backend/.env.example`, `.env.example` (bổ sung `REDIS_HOST`, `REDIS_PORT`, `REDIS_PASSWORD`, `BILLING_CRON`, `DEFAULT_SERVICE_FEE`, `INVOICE_DUE_DAYS`)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Công thức chính xác: `total_amount = monthly_rent + (electric_curr - electric_prev) * electricity_unit_price + (water_curr - water_prev) * water_unit_price + service_fee`.
  - Xử lý từng hợp đồng `ACTIVE` trong `$transaction`, dựa vào `UNIQUE(contract_id, billing_month)` và bắt xung đột (`P2002` / `ON CONFLICT DO NOTHING`) để bỏ qua an toàn khi chạy lặp.
  - Mỗi lần chạy job ghi structured JSON log (Pino) chứa đủ: `jobId`, `billingMonth`, `createdCount`, `skippedCount`, `failedCount`, `durationMs`.
  - Đầy đủ API: `GET /api/invoices`, `GET /api/invoices/:id`, `PATCH /api/invoices/:id/mark-paid` (ghi audit log), `POST /api/billing/run` (`OWNER`/`MANAGER`).
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Chạy sinh hóa đơn lần 1:
    curl -i -X POST http://localhost:3000/api/billing/run -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"billingMonth":"2026-12"}'
    # Chạy sinh hóa đơn lần 2 cho cùng tháng 2026-12:
    curl -i -X POST http://localhost:3000/api/billing/run -H "Authorization: Bearer <OWNER_TOKEN>" -H "Content-Type: application/json" -d '{"billingMonth":"2026-12"}'
    # Kiểm tra log JSON lần 1 có createdCount > 0, lần 2 có createdCount = 0 và skippedCount > 0; kiểm tra DB không có bản ghi trùng:
    docker compose -f ../docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT contract_id, billing_month, COUNT(*) FROM invoices GROUP BY contract_id, billing_month HAVING COUNT(*) > 1;"
    ```

### - [ ] `P3-T3` — BullMQ Notification Queue & Worker gửi thông báo nhắc đóng tiền (Telegram & Email SMTP)
- **Mục tiêu:** Triển khai hàng đợi `notifications` trên BullMQ với cơ chế retry + exponential backoff để gửi thông báo khi phát sinh hóa đơn mới, sắp đến hạn hoặc quá hạn (`PENDING` -> `OVERDUE`) qua Telegram Bot API và Email (SMTP), lưu đầy đủ log vào bảng `notification_logs`.
- **Phụ thuộc:** `P3-T2`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/notifications/notifications.module.ts`, `notifications.service.ts`, `notifications.processor.ts`, `notifications.scheduler.ts`
  - `backend/src/notifications/providers/telegram.provider.ts`, `backend/src/notifications/providers/email.provider.ts`
  - `backend/src/notifications/notifications.processor.spec.ts`
  - `backend/src/billing/billing.processor.ts` (đẩy job vào queue `notifications` khi tạo hóa đơn mới)
  - `backend/src/app.module.ts`
  - `backend/.env.example`, `.env.example` (bổ sung `TELEGRAM_BOT_TOKEN`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, `REMINDER_CRON`, `REMINDER_DAYS_BEFORE_DUE`)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Cấu hình BullMQ job retry với exponential backoff (`attempts`, `backoff: { type: 'exponential', delay: ... }`).
  - Gửi Telegram nếu người thuê có `telegram_chat_id` và gửi Email qua SMTP (`nodemailer`), không hardcode token/password.
  - Mọi lần gửi thành công/thất bại đều lưu bảng `notification_logs` (`invoice_id`, `channel`, `recipient`, `status`, `error_message`, `sent_at`) và ghi JSON log Pino.
  - Repeatable job nhắc nợ tự cập nhật hóa đơn `PENDING` quá `due_date` sang `OVERDUE` và đẩy job nhắc đóng tiền.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Chạy billing/run và kiểm tra bảng notification_logs có bản ghi tương ứng:
    docker compose -f ../docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "SELECT invoice_id, channel, status, sent_at FROM notification_logs ORDER BY sent_at DESC LIMIT 10;"
    ```

---

## Phase 4: Ticket Workflow (State Machine) & Frontend React/TS (3 Role)

### - [ ] `P4-T1` — Backend Module Ticket Workflow (`/api/tickets`, `/api/tickets/:id/status`) đúng State Machine
- **Mục tiêu:** Triển khai API tạo, xem và chuyển trạng thái ticket sự cố tuân thủ tuyệt đối state machine trong `docs/spec.md`, từ chối HTTP `400` với mọi chuyển đổi không hợp lệ và áp dụng RBAC chặt chẽ.
- **Phụ thuộc:** `P2-T3`, `P2-T4`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/src/tickets/tickets.module.ts`, `tickets.controller.ts`, `tickets.service.ts`, `ticket-state-machine.ts`
  - `backend/src/tickets/dto/create-ticket.dto.ts`, `update-ticket-status.dto.ts`, `query-tickets.dto.ts`
  - `backend/src/tickets/tickets.service.spec.ts` (test đầy đủ 4 nhánh hợp lệ + các nhánh lỗi `400` + RBAC `403`)
  - `backend/src/app.module.ts`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - State machine hợp lệ duy nhất:
    - `OPEN -> IN_PROGRESS` (`MANAGER`/`OWNER`)
    - `IN_PROGRESS -> RESOLVED` (`MANAGER`/`OWNER`)
    - `RESOLVED -> CLOSED` (`TENANT` tạo ticket hoặc `MANAGER`/`OWNER`)
    - `RESOLVED -> IN_PROGRESS` (`TENANT` tạo ticket phản hồi chưa xử lý xong hoặc `MANAGER`/`OWNER`)
  - Mọi chuyển đổi trạng thái khác trả HTTP `400 Bad Request`; sai quyền truy cập/vai trò trả HTTP `403 Forbidden`.
  - Audit log JSON ghi nhận thao tác tạo và đổi trạng thái ticket.
  - Kiểm chứng:
    ```bash
    cd backend && npm run lint && npm run test && npm run build
    # Kiểm thử chuyển trạng thái không hợp lệ OPEN -> CLOSED -> kỳ vọng HTTP 400
    curl -i -X PATCH http://localhost:3000/api/tickets/<TICKET_ID>/status -H "Authorization: Bearer <MANAGER_TOKEN>" -H "Content-Type: application/json" -d '{"status":"CLOSED"}'
    # Kiểm thử chuỗi hợp lệ: OPEN -> IN_PROGRESS -> RESOLVED -> IN_PROGRESS -> RESOLVED -> CLOSED
    ```

### - [ ] `P4-T2` — Khởi tạo Frontend React + TypeScript + Vite + Tailwind CSS, API Client & Auth/RBAC Routing
- **Mục tiêu:** Thiết lập ứng dụng `frontend/` theo đúng stack (React, TypeScript, Vite, Tailwind CSS), tách biệt rõ tầng API/data contract với tầng UI presentation, xây dựng màn hình đăng nhập và khung điều hướng phân quyền cho 3 role.
- **Phụ thuộc:** `P1-T4`.
- **Danh sách file dự kiến tạo/sửa:**
  - `frontend/package.json`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `frontend/tailwind.config.js`, `frontend/postcss.config.js`, `frontend/index.html`
  - `frontend/.env.example` (`VITE_API_BASE_URL`)
  - `frontend/src/types/auth.ts`, `frontend/src/types/models.ts`
  - `frontend/src/api/client.ts`, `frontend/src/api/auth.api.ts`
  - `frontend/src/contexts/AuthContext.tsx`
  - `frontend/src/components/layout/AppLayout.tsx`, `frontend/src/components/auth/ProtectedRoute.tsx`
  - `frontend/src/pages/LoginPage.tsx`, `frontend/src/App.tsx`, `frontend/src/main.tsx`, `frontend/src/index.css`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Đăng nhập thành công với cả 3 role (`OWNER`, `MANAGER`, `TENANT`), tự động điều hướng đến dashboard phù hợp và ẩn/chặn route không thuộc quyền.
  - Tự động gắn JWT vào header request và xử lý logout khi nhận `401`.
  - Kiểm chứng:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

### - [ ] `P4-T3` — Frontend — Quản lý Tòa nhà, Phòng, Hợp đồng, Người dùng & Component Upload MinIO Presigned URL
- **Mục tiêu:** Xây dựng các trang quản trị lõi cho `OWNER`/`MANAGER` và component upload/download tệp dùng trực tiếp MinIO Presigned URL (CCCD, hợp đồng).
- **Phụ thuộc:** `P2-T4`, `P4-T2`.
- **Danh sách file dự kiến tạo/sửa:**
  - `frontend/src/api/buildings.api.ts`, `rooms.api.ts`, `contracts.api.ts`, `users.api.ts`, `files.api.ts`
  - `frontend/src/components/files/PresignedFileUpload.tsx`, `frontend/src/components/files/AttachmentList.tsx`
  - `frontend/src/pages/BuildingsPage.tsx` (CRUD tòa nhà, đơn giá điện–nước, gán `MANAGER` cho `OWNER`)
  - `frontend/src/pages/UsersPage.tsx` (quản lý tài khoản `MANAGER`/`TENANT`, cấu hình `telegram_chat_id`)
  - `frontend/src/pages/RoomsPage.tsx` (CRUD phòng, lọc theo tòa nhà/trạng thái)
  - `frontend/src/pages/ContractsPage.tsx` (lập hợp đồng, kết thúc hợp đồng, upload/xem file hợp đồng & CCCD)
  - `frontend/src/App.tsx`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Upload file đi đúng luồng `presign-upload` -> HTTP `PUT` trực tiếp lên MinIO -> `confirm`; xem/tải file qua `presign-download`; kiểm tra định dạng (`jpeg/png/pdf`) và giới hạn 10MB ngay trên UI.
  - Giao diện phản ánh đúng quyền hạn giữa `OWNER` và `MANAGER` (ví dụ `MANAGER` không thấy nút xóa tòa nhà hoặc quản lý `OWNER`).
  - Kiểm chứng:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

### - [ ] `P4-T4` — Frontend — Chốt chỉ số Điện–Nước, Hóa đơn, Chạy Billing & Báo cáo Doanh thu
- **Mục tiêu:** Xây dựng giao diện chốt chỉ số điện–nước theo tháng, quản lý hóa đơn, nút kích hoạt sinh hóa đơn thủ công (`POST /api/billing/run`), đánh dấu đã thanh toán (`mark-paid`) và trang tổng quan doanh thu cho `OWNER`.
- **Phụ thuộc:** `P3-T2`, `P4-T3`.
- **Danh sách file dự kiến tạo/sửa:**
  - `frontend/src/api/meter-readings.api.ts`, `frontend/src/api/invoices.api.ts`
  - `frontend/src/pages/DashboardPage.tsx` (tổng quan doanh thu theo trạng thái `PAID`/`PENDING`/`OVERDUE`, tỉ lệ lấp đầy phòng)
  - `frontend/src/pages/MeterReadingsPage.tsx` (chốt & tra cứu chỉ số điện–nước theo tòa nhà, tháng `YYYY-MM`)
  - `frontend/src/pages/InvoicesPage.tsx` (danh sách hóa đơn, chi tiết công thức tính tiền, chạy billing thủ công, đánh dấu `PAID`, xem ảnh minh chứng thanh toán)
  - `frontend/src/App.tsx`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Hiển thị rõ cấu phần tiền phòng, tiền điện, tiền nước, phí dịch vụ và tổng tiền; hỗ trợ kích hoạt sinh hóa đơn lại mà không gây lỗi UI.
  - Kiểm chứng:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

### - [ ] `P4-T5` — Frontend — Ticket Workflow UI & Cổng thông tin hoàn chỉnh cho Người thuê (`TENANT`)
- **Mục tiêu:** Hoàn thiện giao diện quản lý sự cố (Ticket) cho cả 3 role bám sát state machine và xây dựng đầy đủ cổng người thuê (`TENANT`): xem phòng/hợp đồng, xem chỉ số & hóa đơn, upload CCCD/minh chứng thanh toán, tạo & xác nhận đóng/mở lại ticket.
- **Phụ thuộc:** `P4-T1`, `P4-T4`.
- **Danh sách file dự kiến tạo/sửa:**
  - `frontend/src/api/tickets.api.ts`
  - `frontend/src/components/tickets/TicketStatusActions.tsx` (chỉ render hành động chuyển trạng thái hợp lệ theo state machine & role)
  - `frontend/src/pages/TicketsPage.tsx` (danh sách, tạo ticket kèm ảnh sự cố qua MinIO, chuyển trạng thái)
  - `frontend/src/pages/tenant/TenantOverviewPage.tsx` (phòng, hợp đồng, upload/xem CCCD & bản scan hợp đồng)
  - `frontend/src/pages/tenant/TenantInvoicesPage.tsx` (lịch sử điện–nước, hóa đơn của mình, upload ảnh `PAYMENT_PROOF`)
  - `frontend/src/App.tsx`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Đủ tính năng cho cả 3 role theo `docs/spec.md`, không rò rỉ màn hình quản trị sang tài khoản `TENANT`.
  - Mọi nút chuyển trạng thái ticket khớp hoàn toàn state machine backend.
  - Kiểm chứng:
    ```bash
    cd frontend && npx tsc --noEmit && npm run lint && npm run build
    ```

---

## Phase 5: DevOps & Vận hành

### - [ ] `P5-T1` — Multi-stage Dockerfiles, Nginx Reverse Proxy (HTTPS/TLS) & `docker-compose.prod.yml`
- **Mục tiêu:** Đóng gói `backend/` và `frontend/` bằng multi-stage `Dockerfile`, cấu hình Nginx làm reverse proxy có HTTPS/TLS trước toàn bộ hệ thống và dựng full stack production bằng `docker-compose.prod.yml` trên mạng nội bộ tách biệt.
- **Phụ thuộc:** `P4-T5`.
- **Danh sách file dự kiến tạo/sửa:**
  - `backend/Dockerfile`, `backend/.dockerignore`
  - `frontend/Dockerfile`, `frontend/.dockerignore`, `frontend/nginx.conf`
  - `infra/nginx/nginx.conf`, `infra/nginx/conf.d/default.conf`, `infra/nginx/generate-self-signed.sh` (tạo cert cục bộ khi test, không commit private key)
  - `docker-compose.prod.yml`
  - `.env.example` (bổ sung biến domain/TLS/port production)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Multi-stage build giảm kích thước image, container backend chạy bằng non-root user.
  - `docker-compose.prod.yml` tách mạng public (`nginx`) và nội bộ (`postgres`, `redis`, `minio`, `backend`), không expose trực tiếp port PostgreSQL/Redis ra host.
  - Nginx chuyển hướng HTTP -> HTTPS và proxy ổn định Frontend, Backend (`/api`), MinIO presigned URL.
  - Kiểm chứng:
    ```bash
    bash infra/nginx/generate-self-signed.sh
    docker compose -f docker-compose.prod.yml config
    docker compose -f docker-compose.prod.yml build
    docker compose -f docker-compose.prod.yml up -d
    docker compose -f docker-compose.prod.yml ps
    curl -kf https://localhost/api/health
    curl -kI https://localhost/
    ```

### - [ ] `P5-T2` — Observability tập trung với Loki + Promtail (Structured JSON Logs)
- **Mục tiêu:** Triển khai Loki và Promtail thu thập container logs toàn stack, parse được cấu trúc JSON log của NestJS/Pino để truy vấn nhanh log BullMQ billing job và audit log thao tác người dùng.
- **Phụ thuộc:** `P5-T1`.
- **Danh sách file dự kiến tạo/sửa:**
  - `infra/observability/loki-config.yml`
  - `infra/observability/promtail-config.yml`
  - `infra/observability/README.md` (hướng dẫn mẫu truy vấn LogQL cho billing job và audit log)
  - `docker-compose.prod.yml` (tích hợp service `loki` và `promtail`)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Promtail đọc được log từ container `backend` (và các container khác), parse trường JSON (`action`, `billingMonth`, `jobId`, `status`, `userId`).
  - Truy vấn Loki HTTP API trả về log thực tế của job sinh hóa đơn và thao tác user.
  - Kiểm chứng:
    ```bash
    docker compose -f docker-compose.prod.yml up -d loki promtail
    docker compose -f docker-compose.prod.yml exec loki wget -qO- http://localhost:3100/ready
    # Sau khi kích hoạt 1 request POST /api/billing/run, truy vấn Loki kiểm tra log JSON:
    docker compose -f docker-compose.prod.yml exec loki wget -qO- 'http://localhost:3100/loki/api/v1/query?query={service="backend"}|= "billingMonth"'
    ```

### - [ ] `P5-T3` — Backup & Restore PostgreSQL lên MinIO/S3 (Bash Script + Cron + Restore Test)
- **Mục tiêu:** Viết script tự động backup PostgreSQL (`pg_dump` -> `gzip` -> upload MinIO/S3 -> dọn bản cũ theo retention), cấu hình mẫu Cron định kỳ, và viết script khôi phục vào DB sạch để kiểm chứng quy trình Disaster Recovery (DR).
- **Phụ thuộc:** `P5-T1`.
- **Danh sách file dự kiến tạo/sửa:**
  - `infra/scripts/backup-pg.sh`
  - `infra/scripts/restore-pg.sh`
  - `infra/scripts/crontab.example`
  - `infra/scripts/README.md`
  - `.env.example` (bổ sung `MINIO_BACKUP_BUCKET`, `BACKUP_RETENTION_DAYS`)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Cả hai script dùng `set -euo pipefail`, đọc toàn bộ thông tin kết nối từ biến môi trường (không hardcode mật khẩu/key).
  - `backup-pg.sh` tạo tệp nén `.sql.gz` theo timestamp UTC, đẩy lên MinIO và xóa các bản vượt quá `BACKUP_RETENTION_DAYS`.
  - `restore-pg.sh` tải bản backup chỉ định (hoặc mới nhất) từ MinIO và khôi phục thành công vào một database PostgreSQL sạch hoàn toàn.
  - Kiểm chứng:
    ```bash
    bash -n infra/scripts/backup-pg.sh
    bash -n infra/scripts/restore-pg.sh
    # Chạy backup thật lên MinIO:
    ./infra/scripts/backup-pg.sh
    # Tạo DB sạch và kiểm thử restore thật:
    ./infra/scripts/restore-pg.sh --target-db proptech_restore_test
    docker compose -f docker-compose.dev.yml exec postgres psql -U "$POSTGRES_USER" -d proptech_restore_test -c "SELECT table_name FROM information_schema.tables WHERE table_schema='public' ORDER BY table_name;"
    ```

### - [ ] `P5-T4` — CI/CD Pipeline với GitLab CI và Trivy Security Scan (`.gitlab-ci.yml`)
- **Mục tiêu:** Thiết lập pipeline tự động kiểm tra chất lượng mã nguồn, build Docker images, quét lỗ hổng bảo mật container image bằng Trivy, đẩy image lên registry và deploy an toàn.
- **Phụ thuộc:** `P5-T1`, `P5-T3`.
- **Danh sách file dự kiến tạo/sửa:**
  - `.gitlab-ci.yml`
  - `docs/ci-cd.md` (tài liệu danh sách GitLab CI/CD Variables cần khai báo — không chứa giá trị thật)
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Pipeline gồm đủ các stage: `lint_test` (Prisma validate, lint, typecheck, unit test `backend` & `frontend`), `build` (multi-stage images), `security_scan` (Trivy quét lỗ hổng `HIGH,CRITICAL`, lưu báo cáo artifact), `push`, `deploy`.
  - Không hardcode bất kỳ token, mật khẩu hay SSH key nào trong `.gitlab-ci.yml`.
  - Kiểm chứng:
    ```bash
    python3 -c "import yaml; yaml.safe_load(open('.gitlab-ci.yml')); print('YAML valid')"
    # Chạy thử Trivy scan cục bộ trên image đã build:
    docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy:latest image --severity HIGH,CRITICAL --exit-code 0 proptech-backend:latest
    ```

### - [ ] `P5-T5` — Infrastructure as Code (Terraform) & Configuration Management (Ansible)
- **Mục tiêu:** Hoàn thiện cấu hình Terraform khởi tạo máy chủ và mạng/firewall cơ bản, cùng Ansible playbook hardening máy chủ (user, SSH, UFW, cài Docker, cài cron backup) và triển khai stack production.
- **Phụ thuộc:** `P5-T1`, `P5-T2`, `P5-T3`.
- **Danh sách file dự kiến tạo/sửa:**
  - `infra/terraform/versions.tf`, `infra/terraform/variables.tf`, `infra/terraform/main.tf`, `infra/terraform/outputs.tf`, `infra/terraform/terraform.tfvars.example`, `infra/terraform/README.md`
  - `infra/ansible/ansible.cfg`, `infra/ansible/inventory.ini.example`, `infra/ansible/group_vars/all.yml.example`
  - `infra/ansible/playbooks/setup-server.yml` (hardening SSH, non-root user, UFW chỉ mở 22/80/443, cài Docker & Compose, cấu hình cron backup)
  - `infra/ansible/playbooks/deploy.yml` (đồng bộ cấu hình, pull images, khởi chạy `docker-compose.prod.yml`, chạy `prisma migrate deploy`)
  - `infra/ansible/README.md`
- **Tiêu chí hoàn thành & lệnh kiểm chứng:**
  - Terraform cấu hình đúng nguyên tắc bảo mật (chỉ mở cổng `22`, `80`, `443`; không commit `*.tfstate*` hoặc secret thực).
  - Ansible playbook idempotent, dùng biến môi trường / Ansible Vault cho secret, không hardcode mật khẩu.
  - Kiểm chứng:
    ```bash
    # Kiểm tra Terraform (nếu đã cài terraform CLI):
    terraform -chdir=infra/terraform fmt -check
    terraform -chdir=infra/terraform init -backend=false
    terraform -chdir=infra/terraform validate
    # Kiểm tra cú pháp YAML & Ansible playbook:
    python3 -c "import yaml, glob; [yaml.safe_load(open(f)) for f in glob.glob('infra/ansible/**/*.yml', recursive=True)]; print('Ansible YAML valid')"
    ansible-playbook -i infra/ansible/inventory.ini.example --syntax-check infra/ansible/playbooks/setup-server.yml infra/ansible/playbooks/deploy.yml
    ```
