# Môi trường và quy trình phát hành

## Các môi trường

| | dev | demo | staging | production |
|---|---|---|---|---|
| Ở đâu | Máy lập trình viên, CI | Render + Supabase (hiện có) | Render + Supabase (giai đoạn đầu), sau là K8s | K8s (Helm) hoặc Render khi pilot |
| Cập nhật | Mỗi lần chạy | Tự động khi merge vào `main` | Tự động khi merge vào `main` | Khi gắn tag `vX.Y.Z` và được duyệt |
| Đăng nhập | Dev (email) | Dev (email) | Keycloak | Keycloak |
| Dữ liệu | Seed demo | Seed demo | Dữ liệu giả, không seed tự động | Thật |
| Tệp đính kèm | Postgres | Postgres | Postgres hoặc S3 | S3 (bắt buộc) |
| Nhãn trên web | DEV | DEMO | STAGING | (không có) |

Server kiểm cấu hình khi khởi động (`environmentProblems` trong `@crm/nest-common`): staging và production
từ chối chạy nếu còn đăng nhập dev, seed demo, thiếu OIDC hoặc `METRICS_TOKEN`; production còn bắt buộc
CORS liệt kê rõ, tệp ở S3, worker chạy riêng.

Web dùng **một bản build cho mọi môi trường**: địa chỉ API, Keycloak, nhãn môi trường đặt lúc chạy bằng biến
`CRM_API_URL`, `CRM_OIDC_ISSUER`, `CRM_OIDC_CLIENT_ID`, `CRM_DEV_LOGIN`, `CRM_APP_ENV`, `CRM_RELEASE`
(`serve.mjs` sinh `/runtime-config.js`). Không đặt thì dùng `VITE_*` lúc build như trước.

Xem bản đang chạy: `GET /version` (phiên bản, commit, môi trường, thời điểm khởi động).

## Luồng làm việc hằng ngày

1. Tạo nhánh từ `main` (`khung/...`, `mod/m1-...`, `sua/...`).
2. Mở pull request. CI chạy: kiểm migration (chỉ được thêm file mới), build, typecheck, test (có DB), OpenAPI khớp code, test giao diện e2e, lint Helm.
3. Có người duyệt, CI xanh thì merge (squash). Merge vào `main` thì demo/staging tự cập nhật.
4. Kiểm nhanh trên staging theo danh sách ở mục "Kiểm tra sau triển khai".

## Phát hành lên production

1. Trên `main`, tăng `version` trong `package.json` gốc theo SemVer
   (sửa lỗi: tăng số cuối; tính năng mới tương thích: số giữa; thay đổi phá vỡ API: số đầu), merge PR đó.
2. Gắn tag trùng version và đẩy lên: `git tag v0.2.0 && git push origin v0.2.0`.
3. Workflow **Phát hành** (`.github/workflows/release.yml`) chạy:
   - kiểm tag nằm trên `main` và khớp `package.json`;
   - chạy lại build, typecheck, test;
   - build và đẩy image `ghcr.io/<owner>/agentic-crm-{server,worker,web}:vX.Y.Z`;
   - tạo GitHub Release với ghi chú tự sinh từ các PR;
   - **dừng chờ duyệt** ở môi trường `production`, người duyệt bấm Approve thì đẩy nhánh `production` tới tag
     và gọi `PRODUCTION_DEPLOY_HOOK` nếu có.
4. Kiểm tra sau triển khai (mục dưới). Có vấn đề thì quay lui.

### Cài đặt một lần trên GitHub (chủ repo làm)
- Settings › Environments › tạo `production`, bật **Required reviewers** (ít nhất 1 người), chỉ cho tag `v*`.
- Settings › Branches: bảo vệ `main` (bắt buộc PR, CI xanh) và `production` (chỉ workflow được đẩy).
- Nếu dịch vụ production có deploy hook (Render) thì thêm secret `PRODUCTION_DEPLOY_HOOK` vào môi trường `production`.

## Migration an toàn
- Chỉ thêm file mới, không sửa file đã phát hành (CI chặn).
- Theo kiểu **mở rộng rồi thu gọn**: bản N thêm cột/bảng mới (có mặc định, cho phép null), code ghi cả hai;
  bản N+1 mới xóa cột cũ. Nhờ vậy bản cũ vẫn chạy được trên schema mới, quay lui không cần sửa DB.
- Migration chạy khi server khởi động (`MIGRATE_ON_START`) hoặc job `migrate` của Helm trước khi đổi image.
- Thao tác nặng (tạo chỉ mục trên bảng lớn) dùng `CREATE INDEX CONCURRENTLY` ở file riêng, không chung transaction.
- Production: chụp backup (Supabase PITR / pg_dump) trước khi phát hành có migration.

## Quay lui
- Ứng dụng: chạy lại workflow với tag trước, hoặc đặt image về tag trước (`helm rollback` / Render "Rollback" về deploy trước).
- Dữ liệu: nhờ migration mở rộng rồi thu gọn, bản trước vẫn chạy trên schema mới; không chạy "down migration".

## Sửa nóng (hotfix)
1. Nhánh `sua/...` từ `main`, PR như thường (vẫn qua CI).
2. Merge, tăng số cuối version, gắn tag, duyệt phát hành.

## Kiểm tra sau triển khai
- `GET /version` đúng tag; `GET /readyz` trả `ok`.
- Đăng nhập, mở danh sách khách, mở một hồ sơ.
- `/metrics`: `crm_http_errors_total` không tăng bất thường, `crm_outbox_oldest_pending_seconds` < 60.
- Log không có dòng `request lỗi` mới; `crm_client_errors_total` không tăng sau 15 phút.
