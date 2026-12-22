# Technical Specification — PropTech Rental Management Platform

## 1. Kiến trúc tổng thể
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
├── .gitlab-ci.yml        # Build, test, Trivy scan, deploy
├── docker-compose.dev.yml
├── docker-compose.prod.yml
└── AGENTS.md
```

## 2. Phân quyền RBAC (3 vai trò)
| Vai trò | Mã role | Quyền chính |
| :--- | :--- | :--- |
| Chủ trọ | `OWNER` | Toàn quyền quản lý tòa nhà, phòng, tài khoản `MANAGER`, cấu hình đơn giá dịch vụ, xem báo cáo doanh thu, xem toàn bộ hóa đơn/sự cố. |
| Quản lý | `MANAGER` | Quản lý phòng thuộc tòa nhà được gán, lập/kết thúc hợp đồng, chốt chỉ số điện–nước, kích hoạt/theo dõi hóa đơn, xử lý ticket sự cố. Không xóa tòa nhà hoặc quản lý `OWNER`. |
| Người thuê | `TENANT` | Chỉ xem phòng, hợp đồng, chỉ số điện–nước, hóa đơn của chính mình; upload ảnh CCCD/minh chứng thanh toán; tạo và theo dõi ticket sự cố của phòng mình. |

## 3. Lược đồ dữ liệu PostgreSQL (Core Schema)

- `users`: `id`, `email` (unique), `password_hash`, `full_name`, `phone`, `telegram_chat_id`, `role` (`OWNER` | `MANAGER` | `TENANT`), `is_active`, `created_at`
- `buildings`: `id`, `name`, `address`, `owner_id` (FK -> `users`), `electricity_unit_price`, `water_unit_price`, `created_at`
- `building_managers`: `building_id` (FK), `manager_id` (FK), `UNIQUE(building_id, manager_id)`
- `rooms`: `id`, `building_id` (FK), `code` (unique theo tòa nhà), `floor`, `area_sqm`, `base_rent`, `status` (`VACANT` | `OCCUPIED` | `MAINTENANCE`)
- `contracts`: `id`, `room_id` (FK), `tenant_id` (FK -> `users`), `start_date`, `end_date`, `deposit_amount`, `monthly_rent`, `status` (`ACTIVE` | `TERMINATED` | `EXPIRED`), `created_at`
- `meter_readings`: `id`, `room_id` (FK), `billing_month` (`YYYY-MM`), `electric_prev`, `electric_curr`, `water_prev`, `water_curr`, `recorded_by` (FK -> `users`), `recorded_at`, `UNIQUE(room_id, billing_month)`
- `invoices`: `id`, `contract_id` (FK), `room_id` (FK), `billing_month` (`YYYY-MM`), `rent_amount`, `electric_amount`, `water_amount`, `service_fee`, `total_amount`, `due_date`, `status` (`PENDING` | `PAID` | `OVERDUE` | `CANCELLED`), `created_at`, `paid_at`, `UNIQUE(contract_id, billing_month)`
- `tickets`: `id`, `room_id` (FK), `created_by` (FK -> `users`), `assigned_to` (FK -> `users`, nullable), `title`, `description`, `priority` (`LOW` | `MEDIUM` | `HIGH`), `status` (`OPEN` | `IN_PROGRESS` | `RESOLVED` | `CLOSED`), `created_at`, `updated_at`
- `attachments`: `id`, `owner_type` (`USER_ID_CARD` | `CONTRACT` | `TICKET` | `PAYMENT_PROOF`), `owner_id`, `bucket`, `object_key` (unique), `mime_type`, `size_bytes`, `uploaded_by` (FK -> `users`), `created_at`
- `notification_logs`: `id`, `invoice_id` (FK), `channel` (`EMAIL` | `TELEGRAM`), `recipient`, `status` (`SENT` | `FAILED`), `error_message`, `sent_at`

## 4. Đặc tả 4 luồng nghiệp vụ trọng tâm

### 4.1. Scheduler sinh hóa đơn Idempotent (BullMQ + PostgreSQL)
- **Trigger:** Job lặp định kỳ hằng tháng qua BullMQ repeatable job, và endpoint thủ công cho `OWNER`/`MANAGER` để kích hoạt lại khi cần.
- **Công thức:** `total_amount = monthly_rent + (electric_curr - electric_prev) * electricity_unit_price + (water_curr - water_prev) * water_unit_price + service_fee`.
- **Chống sinh trùng:**
  1. Bắt buộc có ràng buộc `UNIQUE(contract_id, billing_month)` ở bảng `invoices`.
  2. Job xử lý từng hợp đồng `ACTIVE` trong transaction, kiểm tra tồn tại hoặc dùng `ON CONFLICT DO NOTHING` / bắt lỗi conflict unique để bỏ qua an toàn.
  3. Chạy job 2 lần liên tiếp cho cùng `billing_month` không được tạo bản ghi trùng và không làm sập worker.
- **Observability:** Ghi log JSON mỗi lần chạy gồm `jobId`, `billingMonth`, `createdCount`, `skippedCount`, `failedCount`, `durationMs`.

### 4.2. Upload & xem tệp qua MinIO Presigned URL
- `POST /api/files/presign-upload`: Kiểm tra RBAC, validate `ownerType`, `mimeType` (`image/jpeg`, `image/png`, `application/pdf`), `sizeBytes` (tối đa 10MB). Trả về `uploadUrl` (hết hạn 5 phút) và `objectKey`.
- Frontend upload thẳng lên MinIO bằng HTTP `PUT`.
- `POST /api/files/confirm`: Backend lưu metadata (`object_key`, `owner_type`, `owner_id`, `bucket`) vào bảng `attachments`.
- `GET /api/files/:id/presign-download`: Kiểm tra RBAC người dùng có quyền xem tệp đó hay không, trả về `downloadUrl` (hết hạn 5 phút).

### 4.3. Ticket Workflow (Xử lý sự cố)
- State machine hợp lệ:
  - `OPEN` -> `IN_PROGRESS` (bởi `MANAGER`/`OWNER`)
  - `IN_PROGRESS` -> `RESOLVED` (bởi `MANAGER`/`OWNER`)
  - `RESOLVED` -> `CLOSED` (bởi `TENANT` tạo ticket hoặc `MANAGER`/`OWNER`)
  - `RESOLVED` -> `IN_PROGRESS` (khi người thuê phản hồi chưa xử lý xong)
- Mọi chuyển đổi trạng thái không hợp lệ phải trả HTTP `400`.

### 4.4. Thông báo nhắc đóng tiền (Email / Telegram)
- Khi hóa đơn mới được tạo hoặc sắp đến hạn / quá hạn (`PENDING` hoặc `OVERDUE`), đẩy job vào BullMQ queue `notifications`.
- Worker gửi qua Telegram (nếu user có `telegram_chat_id`) và/hoặc Email (SMTP).
- Bật cơ chế retry với exponential backoff và ghi kết quả vào `notification_logs`.

## 5. Nhóm API Endpoints chính
- **Auth & Health:** `POST /api/auth/login`, `POST /api/auth/register`, `GET /api/auth/me`, `GET /api/health`
- **Buildings & Rooms:** CRUD `/api/buildings`, `/api/buildings/:id/managers`, `/api/rooms`
- **Contracts & Meters:** CRUD `/api/contracts`, `POST /api/contracts/:id/terminate`, `GET/POST /api/meter-readings`
- **Invoices & Jobs:** `GET /api/invoices`, `GET /api/invoices/:id`, `PATCH /api/invoices/:id/mark-paid`, `POST /api/billing/run`
- **Tickets:** `GET/POST /api/tickets`, `PATCH /api/tickets/:id/status`
- **Files (MinIO):** `POST /api/files/presign-upload`, `POST /api/files/confirm`, `GET /api/files/:id/presign-download`

## 6. Yêu cầu DevOps & Vận hành
1. **Containerization:** Multi-stage `Dockerfile` cho `backend/` và `frontend/`. `docker-compose.dev.yml` chạy local (`postgres`, `redis`, `minio`), `docker-compose.prod.yml` chạy full stack qua mạng nội bộ Docker tách biệt.
2. **Reverse Proxy:** Nginx đứng trước Frontend/Backend/MinIO, cấu hình HTTPS/TLS.
3. **Logging tập trung:** Loki + Promtail thu thập container logs (đặc biệt lọc được log JSON của BullMQ billing job và audit log thao tác user).
4. **Backup & DR:** `infra/scripts/backup-pg.sh` dump PostgreSQL (`pg_dump`), nén `gzip`, upload lên MinIO/S3, thiết lập retention và lên lịch bằng Cron. Kèm `infra/scripts/restore-pg.sh` để kiểm thử khôi phục vào DB sạch.
5. **CI/CD & Security Scan:** `.gitlab-ci.yml` chạy lint/test, build Docker image, quét lỗ hổng image bằng **Trivy**, push registry và deploy.
6. **IaC & Config Management:** `infra/terraform/` khởi tạo server/mạng; `infra/ansible/` cấu hình máy chủ (user, firewall UFW, cài Docker, deploy stack).