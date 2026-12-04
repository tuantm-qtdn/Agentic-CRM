# Tài liệu yêu cầu – Hệ thống Agentic CRM cho doanh nghiệp Việt Nam

Cập nhật: 04/12/2026 · Người yêu cầu: Tuấn · Trạng thái: chờ duyệt

## 1. Tóm tắt

Đề xuất xây một Agentic CRM đa kênh cho SME Việt Nam (bán lẻ, bán online và B2B nhỏ), trong đó AI agent tự trả lời khách trên Zalo/Messenger, chấm điểm và chăm lead, tạo đơn, nhắc thanh toán và cập nhật dữ liệu, còn nhân viên duyệt các bước rủi ro. MVP dự kiến 15 tuần, chia 4 chặng, code quản lý trên một repo GitHub riêng.

Điểm khác biệt so với CRM Việt hiện có (Getfly, MISA AMIS CRM, Bizfly, Base): CRM không chỉ là nơi lưu dữ liệu mà là nơi agent làm việc thay người, có nhật ký hành động, quy tắc duyệt và tuân thủ Luật Bảo vệ dữ liệu cá nhân (hiệu lực 01/01/2026) ngay từ thiết kế.

**4 nguyên tắc kiến trúc Tuấn đã đặt ra (04/12/2026):**

1. **Quy mô hàng chục nghìn khách hàng:** thiết kế cho 50.000 doanh nghiệp (tenant) với tổng hàng trăm triệu hồ sơ khách cuối (mục 7, 8.1).
2. **HA:** không có điểm lỗi đơn; chạy trên tối thiểu 3 zone, mục tiêu 99,95%, RPO ≤ 1 phút, RTO ≤ 15 phút.
3. **Scale out và scale up:** mọi thành phần chạy nhiều bản sao không trạng thái và tự giãn theo tải; dữ liệu chia shard theo tenant; tenant lớn được tách riêng.
4. **Không phụ thuộc một LLM:** LLM Gateway dùng adapter, mặc định LLM của VNPT, khách hàng có thể tự cắm LLM của mình (mục 8.2).

**Tuấn cần duyệt 5 điểm** (chi tiết ở mục 10):

1. Phân khúc mục tiêu của MVP: bán lẻ đa kênh trước, B2B sau.
2. Phạm vi MVP: 8 module lõi + 4 agent (mục 4 và 5).
3. Tech stack và hạ tầng HA trên Kubernetes, triển khai được cả SaaS lẫn on-premise (mục 8).
4. LLM qua Gateway đa nhà cung cấp: dựng sẵn khung adapter VNPT (chưa có API), chạy thật bằng OpenAI-compatible, khách tự cắm được LLM (mục 8.2).
5. Repo GitHub: đã có `tuantm-qtdn/Agentic-CRM`.

## 2. CRM truyền thống và Agentic CRM

CRM truyền thống là hệ thống ghi chép: người nhập liệu, người bấm nút, quy tắc cố định. Agentic CRM là hệ thống làm việc: AI agent đọc dữ liệu khách hàng hợp nhất, tự lập kế hoạch và thực thi chuỗi bước trong giới hạn cho phép, và chuyển cho người khi gặp ca khó hoặc rủi ro ([Salesforce](https://www.salesforce.com/nl/crm/what-is-crm/agentic-crm/)). HubSpot và Salesforce đều đã tái cấu trúc sản phẩm quanh agent trong 2025–2026 ([HubSpot](https://www.hubspot.com/company-news/introducing-the-agentic-customer-platform)).

| Tiêu chí | CRM truyền thống | Agentic CRM |
| --- | --- | --- |
| Vai trò dữ liệu | Lưu bản ghi do người nhập | Agent đọc và suy luận trên dữ liệu hợp nhất, tự cập nhật bản ghi từ hội thoại |
| Ai khởi tạo hành động | Nhân viên | Agent theo mục tiêu, sự kiện và lịch; người duyệt bước rủi ro |
| Tự động hóa | Workflow if/then cố định | Suy luận theo ngữ cảnh, chọn công cụ (tool) phù hợp, tự điều chỉnh theo kết quả |
| Kênh chat | Nhân viên trả lời thủ công trong inbox | Agent trả lời 24/7, hiểu tiếng Việt không dấu, viết tắt, tạo đơn ngay trong chat |
| Cá nhân hóa | Phân khúc và template có sẵn | Theo hành vi thời gian thực của từng khách |
| Báo cáo | Dashboard tĩnh, người tự đọc | Hỏi đáp bằng tiếng Việt, agent tự phát hiện bất thường và đề xuất việc cần làm |
| Vai trò con người | Làm hầu hết các bước | Giám sát, xử lý ngoại lệ, chiến lược |
| Rủi ro mới | Ít | Agent sai, ảo giác, lộ dữ liệu; cần guardrail, nhật ký, giới hạn quyền, chi phí LLM |

Kết luận cho thiết kế: lõi CRM (khách hàng, deal, đơn, ticket) vẫn phải chuẩn như CRM truyền thống, vì agent chỉ tốt bằng dữ liệu nó đọc được. Lớp agent là phần thêm vào, gồm 5 thành phần: dữ liệu hợp nhất, động cơ suy luận (LLM), bộ công cụ hành động, guardrail và cơ chế người duyệt.

## 3. Doanh nghiệp Việt Nam cần gì ở CRM

SME Việt bán hàng chủ yếu qua chat (Zalo, Messenger) và sàn TMĐT, thanh toán bằng chuyển khoản QR, nên CRM phải gom hội thoại và đơn từ nhiều kênh về một hồ sơ khách. CRM nhập liệu thủ công là lý do lớn nhất khiến SME bỏ dùng; agent tự ghi nhận từ hội thoại giải quyết đúng điểm này.

**Bối cảnh thị trường (số liệu đã kiểm tra):**

- Bán lẻ online trên 4 sàn lớn năm 2025 đạt khoảng 16,35 tỷ USD (+35%); Shopee chiếm 56,04% GMV, TikTok Shop 41,31% (tăng từ 29%), số nhà bán giảm 7,43% còn \~601.800, thị trường chuyển sang tập trung giữ chân khách ([Metric qua The Investor](https://theinvestor.vn/online-retail-sales-in-vietnam-jump-35-to-over-16-bln-in-2025-report-d18140.html)).
- CRM nội địa phổ biến: Getfly, MISA AMIS CRM (tự quảng bá là CRM có AI cho DN Việt), Bizfly, Base ([MISA](https://amis.misa.vn/crm/)). Chưa có sản phẩm nội địa nào định vị rõ là agentic: agent tự thực thi chuỗi bước có duyệt.

**Nhu cầu đặc thù và yêu cầu tương ứng:**

| Nhu cầu | Thực tế Việt Nam | Yêu cầu cho hệ thống |
| --- | --- | --- |
| Kênh chat | Zalo là kênh CSKH số 1; Messenger cho bán hàng qua Facebook | Inbox hợp nhất Zalo OA + Messenger + webchat; gửi ZNS/ZBS (tin giao dịch theo template) |
| Giới hạn Zalo OA | OpenAPI/chatbot chỉ mở từ gói Tăng trưởng (2,5 triệu đ/năm); tin tư vấn miễn phí trong 48 giờ sau tương tác cuối, ngoài cửa sổ 55 đ/tin, OpenAPI chỉ gửi được trong 7 ngày ([Quasa, 11/2026](https://quasa.io/vi/media/chon-goi-zalo-oa-the-nao-khi-api-chi-mo-tu-tang-truong)) | Agent phải biết cửa sổ gửi tin; ngoài 7 ngày chuyển sang ZNS/ZBS template; đếm chi phí tin |
| Sàn TMĐT | Shopee + TikTok Shop gần như toàn bộ thị trường | Đồng bộ đơn, khách, trạng thái giao hàng từ Shopee và TikTok Shop Open API (giai đoạn 3) |
| Thanh toán | Chuyển khoản QR (VietQR) phổ biến nhất; ví MoMo, VNPay; COD | Tạo link/QR thanh toán VNPay, MoMo, VietQR động; webhook đối soát tự động; agent nhắc công nợ |
| Hóa đơn điện tử | Nghị định 254/2026/NĐ-CP hiệu lực 01/07/2026, thay NĐ 123/2020 và NĐ 70/2025; cho phép ghi "bán cho người tiêu dùng" khi khách không cung cấp đủ thông tin ([EY](https://www.ey.com/vi_vn/technical/tax/tax-and-law-updates/nghi-dinh-254-2026-nd-cp-ve-hoa-don-dien-tu-va-chung-tu-dien-tu)) | Không tự làm phần mềm HĐĐT; kết nối qua API nhà cung cấp (MISA meInvoice, Viettel S-Invoice, VNPT, EasyInvoice) để phát hành từ đơn |
| Dữ liệu cá nhân | Luật BVDLCN và Nghị định 356/2025/NĐ-CP hiệu lực 01/01/2026, thay NĐ 13/2023 ([EY](https://www.ey.com/vi_vn/technical/tax/tax-and-law-updates/nghi-dinh-so-356-2025-nd-cp-quy-dinh-chi-tiet-mot-so-dieu-va-bien-phap-thi-hanh-luat-bao-ve-du-lieu-ca-nhan), [PwC](https://www.pwc.com/vn/vn/publications/legal-news-brief/20260128-new-rules-personal-data-protection.html)) | Xem mục 7: lưu bằng chứng đồng ý, cấm tick sẵn, quyền chủ thể dữ liệu, đánh giá tác động khi chuyển dữ liệu ra nước ngoài (gọi LLM nước ngoài) |
| Ngôn ngữ | Tiếng Việt không dấu, teencode, viết tắt, địa chỉ theo đơn vị hành chính mới sau sáp nhập 2025 | Agent và tìm kiếm hiểu tiếng Việt không dấu; chuẩn hóa SĐT và địa chỉ |
| Định danh khách | SĐT là khóa chính thực tế, không phải email | Gộp hồ sơ theo SĐT, Zalo user ID, Facebook PSID |
| Tổ chức bán hàng | Đội nhỏ, cộng tác viên, nhiều chi nhánh | Phân quyền theo chi nhánh/nhóm, giao lead tự động, hoa hồng đơn giản |

**Ba mô hình khách hàng mục tiêu:**

- **Bán lẻ đa kênh (B2C, ưu tiên MVP):** chốt đơn qua chat, đơn nhiều nhưng giá trị nhỏ, cần trả lời nhanh và chăm sóc sau bán, tái mua.
- **B2B / dịch vụ:** chu kỳ bán dài, báo giá, hợp đồng, nhiều người ra quyết định; cần pipeline, báo giá và nhắc việc.
- **Chuỗi / nhượng quyền:** nhiều chi nhánh, tích điểm thành viên, cần phân quyền và báo cáo theo chi nhánh.

## 4. Phạm vi và các module

MVP gồm 8 module lõi (M1–M8) cùng Integration Hub (M14) có sẵn cổng cho tổng đài, SMS và email đủ để một shop bán lẻ đa kênh vận hành hằng ngày; 5 module còn lại vào giai đoạn sau. Hệ thống là SaaS đa tenant ngay từ đầu (mỗi doanh nghiệp một tenant).

| # | Module | Chức năng chính | Giai đoạn |
| --- | --- | --- | --- |
| M1 | Tài khoản, tenant, phân quyền | Đăng ký doanh nghiệp, mời nhân viên, vai trò (Chủ, Quản lý, Sale, CSKH), phân quyền theo chi nhánh/nhóm, đăng nhập email + OTP | MVP |
| M2 | Khách hàng 360 | Hồ sơ khách gộp theo SĐT/Zalo ID/PSID/email, công ty (B2B), tag, phân khúc, dòng thời gian tương tác (chat, cuộc gọi, SMS, email, đơn), trường tùy chỉnh, import Excel, chống trùng | MVP |
| M3 | Lead và Pipeline | Lead từ chat/form/cuộc gọi/import, chấm điểm, giao tự động, deal theo giai đoạn (Kanban), lý do thắng/thua | MVP |
| M4 | Inbox đa kênh | Zalo OA, Facebook Messenger, webchat; gán hội thoại, ghi chú nội bộ, trả lời mẫu, agent trả lời hoặc soạn nháp | MVP |
| M5 | Sản phẩm và Đơn hàng | Danh mục, giá, tồn kho đơn giản, tạo đơn từ chat, trạng thái đơn, báo giá PDF (B2B) | MVP |
| M6 | Thanh toán | Link/QR VNPay, MoMo, VietQR; webhook đối soát; công nợ | MVP |
| M7 | Công việc và nhắc việc | Task, lịch hẹn, nhắc tự động, SLA phản hồi | MVP |
| M8 | Agent Studio và Nhật ký AI | Bật/tắt agent, cấu hình mục tiêu, giọng điệu, kho kiến thức, quy tắc duyệt, hàng đợi duyệt, nhật ký hành động, chi phí token | MVP |
| M14 | Integration Hub | Khung tích hợp chung: interface chuẩn theo loại kênh, registry adapter, cấu hình theo tenant (secret trong Vault), webhook vào qua Kafka, adapter giả lập để test | MVP |
| M15 | Tổng đài (Voice) | Click-to-call từ hồ sơ khách, popup thông tin khách khi có cuộc gọi đến, ghi âm, lịch sử cuộc gọi (CDR), cuộc gọi nhỡ tạo task gọi lại | MVP: interface + adapter SIP/webhook chung; GĐ2: adapter nhà cung cấp VN, AI tóm tắt cuộc gọi |
| M16 | SMS | Gửi SMS brandname theo template (OTP, giao dịch, CSKH), báo cáo trạng thái gửi, từ chối nhận tin | MVP: interface + adapter HTTP chung; GĐ2: adapter nhà cung cấp VN |
| M17 | Email | Gửi email giao dịch và hàng loạt, template, theo dõi mở/click/bounce, hủy đăng ký, xác thực tên miền (SPF, DKIM, DMARC) | MVP: interface + SMTP; GĐ2: adapter dịch vụ gửi email |
| M9 | Báo cáo và Hỏi đáp dữ liệu | Dashboard doanh số, phễu, hiệu suất nhân viên và agent; hỏi bằng tiếng Việt | Giai đoạn 2 (dashboard cơ bản có trong MVP) |
| M10 | Marketing đa kênh | Chiến dịch trên email, SMS, ZNS/ZBS, Messenger qua các cổng M15–M17; hành trình chăm sóc tự động; A/B test; khảo sát NPS | Giai đoạn 2 |
| M11 | Ticket CSKH | Ticket đổi trả/khiếu nại, SLA, phân loại tự động | Giai đoạn 2 |
| M12 | Tích hợp TMĐT và Hóa đơn | Shopee, TikTok Shop; HĐĐT qua MISA meInvoice/Viettel/VNPT | Giai đoạn 3 |
| M13 | Tuân thủ dữ liệu cá nhân | Quản lý đồng ý theo từng kênh (gọi, SMS, email, Zalo), yêu cầu của chủ thể dữ liệu, xuất/xóa dữ liệu, lưu trữ theo thời hạn | Nền tảng trong MVP, giao diện đầy đủ giai đoạn 2 |

**Ngoài phạm vi:** kế toán, kho vận đầy đủ (WMS), POS bán tại quầy, tự xây hạ tầng tổng đài/SMS/email (luôn tích hợp qua nhà cung cấp), app mobile native (MVP dùng web responsive/PWA).

**Cách "chìa sẵn" tích hợp (M14):** mỗi loại kênh có một interface cố định, nhà cung cấp nào cũng chỉ là một adapter cắm vào.

| Interface | Thao tác chuẩn | Sự kiện nhận về (qua Kafka) | Ví dụ nhà cung cấp sẽ cắm (GĐ2, cần Tuấn chọn) |
| --- | --- | --- | --- |
| `VoiceProvider` | gọi ra (click-to-call), chuyển máy, lấy file ghi âm | cuộc gọi đến, kết thúc, CDR, cuộc gọi nhỡ | Tổng đài cloud hoặc SIP trunk của nhà mạng (VNPT, Viettel, FPT) |
| `SmsProvider` | gửi theo template brandname, kiểm tra số dư | trạng thái gửi, tin trả lời | SMS brandname của nhà mạng hoặc đại lý |
| `EmailProvider` | gửi đơn/lô, quản lý template | giao thành công, mở, click, bounce, hủy đăng ký | SMTP, dịch vụ gửi email qua API |
| `MessagingProvider` | gửi tin, gửi template | tin đến, đã đọc | Zalo OA/ZNS, Messenger, webchat |
| `PaymentProvider`, `InvoiceProvider`, `CommerceProvider` | tạo thanh toán, phát hành hóa đơn, đồng bộ đơn | kết quả thanh toán, trạng thái hóa đơn, đơn mới | VNPay, MoMo, VietQR; MISA, Viettel, VNPT; Shopee, TikTok Shop |

Mọi tương tác qua các cổng này đều ghi vào dòng thời gian khách (M2), kiểm tra đồng ý theo kênh (M13) trước khi gửi, và trở thành công cụ mà agent gọi được (ví dụ A3 nhắc thanh toán bằng SMS khi khách không dùng Zalo). Webhook công khai có tài liệu OpenAPI để đối tác tự viết adapter.

## 5. Các AI agent và quy tắc tự động hóa

MVP có 4 agent (A1–A4), mỗi agent chỉ được gọi một bộ công cụ giới hạn và mọi hành động đều ghi nhật ký. Hành động có rủi ro (giảm giá, hoàn tiền, gửi tin hàng loạt, xóa dữ liệu) luôn phải chờ người duyệt.

| Agent | Việc tự làm | Công cụ được gọi | Cần người duyệt khi | Giai đoạn |
| --- | --- | --- | --- | --- |
| A1. Agent Tư vấn bán hàng (chat) | Trả lời Zalo/Messenger/webchat 24/7 từ kho kiến thức và danh mục; hỏi nhu cầu; tạo lead; lên đơn nháp; gửi link/QR thanh toán | tra cứu sản phẩm/tồn kho, tạo/cập nhật khách, tạo đơn nháp, tạo link thanh toán, chuyển người | Khách xin giảm giá ngoài chính sách, khiếu nại, độ tự tin thấp, khách yêu cầu gặp người | MVP |
| A2. Agent Chăm sóc lead (SDR) | Chấm điểm lead, giao cho sale phù hợp, nhắc follow-up, soạn tin chăm sóc theo cửa sổ gửi tin Zalo | chấm điểm, giao lead, tạo task, soạn tin | Gửi tin tới khách ngoài hội thoại đang mở (mặc định duyệt, có thể tắt) | MVP |
| A3. Agent Thu tiền và Sau bán | Theo dõi đơn chưa thanh toán, nhắc thanh toán, xác nhận khi webhook báo đã trả, hỏi thăm sau giao hàng, gợi ý tái mua | đọc đơn/thanh toán, gửi tin/ZNS, tạo task | Gửi ZNS mất phí vượt hạn mức ngày; hoàn tiền | MVP |
| A4. Trợ lý CRM (Copilot) | Nhân viên ra lệnh bằng tiếng Việt: tóm tắt khách, soạn báo giá, tạo task, trả lời câu hỏi số liệu | toàn bộ công cụ trong phạm vi quyền của người dùng | Thao tác hàng loạt, xóa | MVP |
| A5. Agent Marketing | Đề xuất phân khúc, soạn chiến dịch, chọn thời điểm gửi, đo kết quả | phân khúc, chiến dịch | Mọi chiến dịch trước khi gửi | Giai đoạn 2 |
| A6. Agent CSKH / Ticket | Phân loại khiếu nại, đề xuất cách xử lý, theo dõi SLA | ticket, đơn | Đổi trả, hoàn tiền | Giai đoạn 2 |
| A7. Agent Phân tích | Phát hiện bất thường (doanh số giảm, lead bị bỏ quên), báo cáo tuần tự động | đọc số liệu | Không (chỉ đọc) | Giai đoạn 2 |

**Quy tắc chung (guardrail):**

- **4 mức tự chủ** cấu hình theo từng agent: Tắt → Chỉ soạn nháp → Tự làm, có duyệt cho bước rủi ro → Tự làm hoàn toàn. Mặc định khi mới cài: "Chỉ soạn nháp".
- **Quyền của agent không vượt quyền của người/vai trò mà nó thay mặt**; dữ liệu giữa các tenant cách ly tuyệt đối.
- **Chỉ trả lời từ dữ liệu có trong hệ thống** (giá, tồn kho, chính sách); không biết thì nói không biết và chuyển người. Giá trong đơn luôn lấy từ danh mục, không do LLM sinh ra.
- **Nhật ký bất biến**: mỗi bước ghi đầu vào, công cụ đã gọi, kết quả, người duyệt, token và chi phí.
- **Giới hạn**: số tin gửi/ngày, ngân sách token/tháng theo tenant, không gửi tin ngoài 8h–21h trừ khi khách nhắn trước.
- **Người luôn chen ngang được**: nhân viên gõ vào hội thoại thì agent tự dừng trên hội thoại đó.
- **Minh bạch**: khách được biết đang chat với trợ lý AI (câu chào cấu hình được).

## 6. User stories (MVP)

22 user story cho 5 vai trò; tiêu chí chấp nhận chi tiết sẽ viết trong issue GitHub khi bắt đầu từng sprint.

| ID | Vai trò | Tôi muốn… | Để… | Module |
| --- | --- | --- | --- | --- |
| US01 | Chủ DN | đăng ký doanh nghiệp và mời nhân viên theo vai trò | mỗi người chỉ thấy dữ liệu của mình/chi nhánh mình | M1 |
| US02 | Chủ DN | kết nối Zalo OA và Fanpage trong vài bước | tin nhắn khách về một chỗ | M4 |
| US03 | Chủ DN | tải lên FAQ, chính sách đổi trả, bảng giá | agent trả lời đúng thông tin của shop | M8 |
| US04 | Chủ DN | chọn mức tự chủ và quy tắc duyệt cho từng agent | kiểm soát rủi ro khi giao việc cho AI | M8 |
| US05 | Chủ DN | xem nhật ký agent đã làm gì và tốn bao nhiêu | đánh giá hiệu quả và chi phí AI | M8 |
| US06 | Chủ DN | xem dashboard doanh số, phễu, số đơn agent chốt | biết kênh và người nào hiệu quả | M9 |
| US07 | Khách hàng | nhắn Zalo lúc 23h và được tư vấn ngay | không phải chờ sáng mai | A1 |
| US08 | Khách hàng | đặt hàng ngay trong chat và nhận QR thanh toán | mua nhanh không cần vào web | A1, M5, M6 |
| US09 | Khách hàng | yêu cầu gặp nhân viên bất cứ lúc nào | giải quyết việc AI không làm được | A1, M4 |
| US10 | Khách hàng | yêu cầu xem hoặc xóa dữ liệu của mình, rút lại đồng ý nhận tin | thực hiện quyền theo Luật BVDLCN | M13 |
| US11 | Sale | thấy danh sách lead đã chấm điểm và lý do | gọi lead nóng trước | M3, A2 |
| US12 | Sale | kéo thả deal qua các giai đoạn trên Kanban | theo dõi pipeline | M3 |
| US13 | Sale | mở hồ sơ khách và đọc tóm tắt AI trước cuộc gọi | nắm bối cảnh trong 30 giây | M2, A4 |
| US14 | Sale | gõ "tạo báo giá cho anh Minh 20 thùng X, chiết khấu 5%" | không phải nhập tay từng trường | A4, M5 |
| US15 | Sale | nhận nhắc follow-up và tin nhắn nháp sẵn | không bỏ quên khách | A2, M7 |
| US16 | Sale | duyệt hoặc sửa nhanh các hành động agent đang chờ | agent chạy tiếp mà vẫn an toàn | M8 |
| US17 | CSKH | thấy mọi hội thoại Zalo/Messenger trong một inbox, lọc theo trạng thái | xử lý nhanh | M4 |
| US18 | CSKH | nhận hội thoại agent chuyển sang kèm tóm tắt | không phải hỏi lại khách | M4, A1 |
| US19 | Kế toán | thấy đơn tự chuyển "đã thanh toán" khi VNPay/MoMo/ngân hàng báo về | không đối soát tay | M6 |
| US20 | Kế toán | xem danh sách công nợ và lịch sử nhắc nợ của agent | thu tiền đúng hạn | M6, A3 |
| US21 | Quản trị | import khách từ Excel, hệ thống gộp trùng theo SĐT | chuyển từ file/CRM cũ sang | M2 |
| US22 | Quản trị | xuất nhật ký truy cập và xử lý dữ liệu cá nhân | đáp ứng kiểm tra tuân thủ | M13 |

## 7. Yêu cầu phi chức năng và tuân thủ

Tuân thủ dữ liệu cá nhân là yêu cầu thiết kế, không phải tính năng thêm sau, vì CRM chứa SĐT, lịch sử giao dịch và hội thoại của khách, và agent gửi nội dung đó tới LLM.

**Tuân thủ Luật BVDLCN + NĐ 356/2025** (theo tóm tắt của [EY](https://www.ey.com/vi_vn/technical/tax/tax-and-law-updates/nghi-dinh-so-356-2025-nd-cp-quy-dinh-chi-tiet-mot-so-dieu-va-bien-phap-thi-hanh-luat-bao-ve-du-lieu-ca-nhan); cần luật sư xác nhận trước khi ra mắt):

- **Đồng ý kiểm chứng được**: lưu thời điểm, kênh, mục đích và nội dung đã đồng ý; không dùng ô tick sẵn; tách đồng ý chăm sóc/quảng cáo với đồng ý xử lý đơn hàng.
- **Quyền của chủ thể dữ liệu**: tiếp nhận yêu cầu xem/sửa/xóa/rút đồng ý; phản hồi trong 2 ngày làm việc, thực hiện trong 10–20 ngày; hệ thống đếm ngược hạn.
- **Dữ liệu nhạy cảm** (ảnh CCCD, thông tin tài khoản ngân hàng/thẻ, lịch sử giao dịch tài chính, theo dõi hành vi): không lưu nếu không cần; nếu lưu thì mã hóa cấp trường và che khi hiển thị.
- **Chuyển dữ liệu ra nước ngoài**: gọi LLM đặt máy chủ ngoài Việt Nam có thể là chuyển dữ liệu xuyên biên giới, cần hồ sơ đánh giá tác động (CTIA) và hợp đồng xử lý dữ liệu. Thiết kế: che/thay thế SĐT, email, số tài khoản trước khi gửi LLM; mặc định dùng LLM của VNPT đặt tại Việt Nam nên tránh được chuyển dữ liệu ra nước ngoài; khi khách tự cắm LLM, khách là bên kiểm soát và tự chịu trách nhiệm hồ sơ chuyển dữ liệu, hệ thống hiển thị cảnh báo nếu endpoint nằm ngoài Việt Nam.
- **Miễn trừ**: doanh nghiệp nhỏ và khởi nghiệp được miễn DPO/DPIA 5 năm từ 01/01/2026, nhưng không áp dụng nếu xử lý dữ liệu nhạy cảm hoặc từ 100.000 chủ thể trở lên. Một SaaS CRM nhiều tenant dễ vượt ngưỡng này.
- **Vai trò**: doanh nghiệp khách hàng là bên kiểm soát; nhà cung cấp CRM là bên xử lý → cần mẫu hợp đồng xử lý dữ liệu (DPA) trong điều khoản sử dụng.
- **Sự cố**: ghi nhận sự cố và lưu hồ sơ tối thiểu 5 năm sau khắc phục; quy trình thông báo trong 72 giờ.

**Phi chức năng khác:**

| Hạng mục | Mục tiêu thiết kế | Nghiệm thu MVP |
| --- | --- | --- |
| Quy mô tenant | 50.000 doanh nghiệp; tenant lớn tới 5 triệu hồ sơ khách | Load test 5.000 tenant giả lập |
| Dữ liệu | 300 triệu hồ sơ khách cuối, 3 tỷ bản ghi tương tác | Shard theo tenant chạy được từ ngày đầu |
| Lưu lượng | 5.000 request/giây đỉnh; 20 triệu tin nhắn/ngày; 100.000 kết nối WebSocket đồng thời | Load test 1.000 request/giây, 20.000 WebSocket |
| Hiệu năng | API p95 < 300 ms; agent trả lời chat < 8 giây (p90, tùy LLM) | Như mục tiêu |
| Sẵn sàng (HA) | 99,95%/tháng; không điểm lỗi đơn; tối thiểu 3 zone; chịu được mất 1 zone | Kiểm thử tắt 1 node DB, 1 node app, 1 node Redis mà không mất dịch vụ |
| Phục hồi (DR) | RPO ≤ 1 phút, RTO ≤ 15 phút trong vùng; sao lưu liên tục (WAL) + bản sao ở vùng thứ 2, RTO liên vùng ≤ 4 giờ | Diễn tập khôi phục từ backup |
| Scale out | Mọi dịch vụ ứng dụng không trạng thái, tự giãn theo CPU và độ dài hàng đợi (HPA/KEDA); thêm shard DB, broker, node tìm kiếm mà không dừng hệ thống | Tự giãn worker khi đẩy 100.000 job vào hàng đợi |
| Scale up | Tăng tài nguyên node DB/Redis/tìm kiếm theo lịch bảo trì không downtime (failover sang bản sao) | Có runbook |
| Không mất dữ liệu | Webhook từ Zalo/Facebook/cổng thanh toán ghi vào hàng đợi bền trước khi trả 200; xử lý idempotent, thử lại, dead-letter | Kiểm thử gửi trùng và mất kết nối |
| Bảo mật | Cách ly tenant (RLS + khóa shard), RBAC, mã hóa TLS và at-rest, secret (token kênh, API key LLM của khách) trong Vault/KMS, audit log | Pentest cơ bản |
| Triển khai | Kubernetes + Helm, không gắn với một cloud; chạy được trên VNPT Cloud, cloud khác hoặc on-premise | Cài trọn bộ bằng một lệnh Helm trên cụm thử |
| Ngôn ngữ | Giao diện tiếng Việt mặc định, sẵn i18n; VND, dd/mm/yyyy, Asia/Ho\_Chi\_Minh | Như mục tiêu |
| Thiết bị | Web responsive, PWA | Như mục tiêu |
| Kiểm thử | Unit, integration, E2E; eval agent tiếng Việt chạy với từng LLM được hỗ trợ; load test trong CI hằng tuần | Như mục tiêu |
| Chi phí AI | Đếm token theo tenant, agent và nhà cung cấp LLM; hạn mức theo gói | Như mục tiêu |

## 8. Kiến trúc đề xuất và tech stack

Đề xuất một monorepo TypeScript, code tổ chức theo module nhưng triển khai thành nhiều dịch vụ không trạng thái để mỗi phần tự giãn riêng. Dữ liệu chia shard theo `tenant_id` ngay từ đầu, mọi giao tiếp bất đồng đi qua hàng đợi bền, và mọi lời gọi LLM đi qua một Gateway không gắn với nhà cung cấp nào.

| Lớp | Lựa chọn | Lý do |
| --- | --- | --- |
| Monorepo | pnpm + Turborepo; `apps/api`, `apps/realtime`, `apps/ingest`, `apps/worker`, `apps/agent`, `apps/web`, `packages/*` | Một codebase, nhiều dịch vụ triển khai và giãn độc lập; mỗi dịch vụ đóng gói thành Docker image riêng |
| Dịch vụ ứng dụng | NestJS (TypeScript): API REST/OpenAPI; Realtime (WebSocket, Socket.IO + Redis adapter); Ingest (nhận webhook kênh và thanh toán); Worker (job nền, đồng bộ); Agent (chạy agent) | Tất cả không trạng thái → scale out bằng thêm bản sao |
| Cơ sở dữ liệu | PostgreSQL 16 + Citus, phân tán theo `tenant_id`; mỗi node có bản sao đồng bộ ở zone khác (Patroni hoặc DB managed); PgBouncer; RLS | Scale out bằng thêm node worker Citus và cân lại shard trực tuyến; tenant lớn tách shard riêng |
| Hàng đợi sự kiện | Kafka (bắt buộc; 3 broker, 3 zone, replication 3, chế độ KRaft), partition theo `tenant_id` | Bền, không mất webhook, giữ thứ tự tin nhắn theo hội thoại, giãn theo partition |
| Cache / realtime | Redis Cluster (3 master + 3 replica): cache, rate limit, phiên, pub/sub WebSocket, job hẹn giờ | HA tự failover |
| Tìm kiếm | OpenSearch (3 node) với bộ phân tích tiếng Việt + không dấu, đồng bộ qua CDC (Debezium) | Tìm khách/hội thoại nhanh trên hàng trăm triệu bản ghi mà không tải DB chính |
| Phân tích | ClickHouse (giai đoạn 2) nhận sự kiện từ Kafka | Báo cáo không đụng DB giao dịch |
| Vector (RAG) | pgvector trên Citus, sau interface `VectorStore` để đổi sang Qdrant/Milvus khi cần | Bắt đầu đơn giản, không khóa lựa chọn |
| LLM | LLM Gateway đa nhà cung cấp (mục 8.2): VNPT mặc định, LLM của khách, các LLM khác | Không phụ thuộc một nhà cung cấp |
| Frontend | Next.js + Tailwind + shadcn/ui + TanStack Query; phục vụ qua CDN | Tĩnh hoá tối đa, không tải backend |
| Lưu file | S3-compatible (VNPT Cloud Object Storage, MinIO đa node khi on-premise), sao chép sang vùng thứ 2 | HA, độc lập cloud |
| Hạ tầng | Bắt buộc Docker + Kubernetes: mọi thành phần chạy dưới dạng container trên K8s (3 zone), Docker Compose cho máy dev, Helm chart, HPA + KEDA (giãn theo độ trễ Kafka), Ingress/LB HA, Vault/KMS cho secret; Terraform | Cùng một bộ cài cho SaaS, VNPT Cloud, on-premise |
| CI/CD | GitHub Actions: lint, test, build image, eval agent, load test hằng tuần; triển khai rolling/canary | Ra bản không downtime |
| Quan sát | OpenTelemetry, Prometheus + Grafana, Loki, Sentry; cảnh báo SLO | Phát hiện sớm, truy vết lỗi agent |

```mermaid
flowchart LR
  CH["Kênh khách hàng<br/>Zalo OA/ZNS, Messenger, webchat<br/>Tổng đài, SMS, Email<br/>Shopee, TikTok (GĐ3)"] <--> API["API – NestJS<br/>REST, WebSocket, webhook"]
  WEB["Web app – Next.js"] <--> API
  API <--> PAY["Thanh toán<br/>VNPay, MoMo, VietQR"]
  API --> INV["Hóa đơn điện tử (GĐ3)"]
  API --> Q["Kafka + Redis Cluster"]
  Q --> AG["Agent Runtime<br/>A1–A4, guardrail, hàng đợi duyệt"]
  AG --> LLM["LLM Gateway<br/>VNPT (khung), OpenAI-compatible, LLM khách tự cắm"]
  AG --> DB[("PostgreSQL + Citus<br/>shard theo tenant")]
  API --> DB
  API --> S3[("Lưu file S3")]
```

Chi tiết: xem `docs/ARCHITECTURE.md`.

Tin nhắn từ Zalo/Messenger/webchat vào API qua webhook, được đẩy vào hàng đợi; Agent Runtime xử lý, gọi công cụ trong phạm vi quyền và gọi LLM qua Gateway đã che dữ liệu cá nhân.

### 8.1 Scale và HA

Hệ thống chia thành các **cell**: mỗi cell là một bộ đầy đủ (dịch vụ + DB + Kafka + Redis + tìm kiếm) trải trên 3 zone, phục vụ khoảng 10.000 tenant. Một control plane nhỏ giữ danh bạ tenant → cell và định tuyến request. Thêm khách thì thêm cell; một cell lỗi chỉ ảnh hưởng tenant của cell đó; tenant rất lớn hoặc on-premise có cell riêng. MVP chạy 1 cell nhưng code đã định tuyến theo tenant.

| Thành phần | HA (khi một phần hỏng) | Scale out | Scale up |
| --- | --- | --- | --- |
| Load balancer / Ingress | ≥ 2 bản, 2 zone | Thêm bản | — |
| API, Realtime, Ingest, Worker, Agent | ≥ 3 bản sao/dịch vụ trải 3 zone, health check, PodDisruptionBudget | HPA theo CPU/RPS; KEDA theo độ trễ Kafka cho Worker, Agent | Tăng CPU/RAM pod (VPA khuyến nghị) |
| PostgreSQL + Citus | Mỗi node có bản sao đồng bộ ở zone khác, tự failover < 30 giây; WAL lưu liên tục ra S3 | Thêm node Citus, cân shard trực tuyến; bản sao đọc cho báo cáo | Nâng cấu hình node theo kiểu lăn bánh (nâng bản sao → failover → nâng node cũ) |
| Kafka | 3 broker, replication 3, min.insync 2 | Thêm broker và partition | Nâng broker lần lượt |
| Redis Cluster | 3 master + 3 replica, tự failover | Thêm shard | Nâng node lần lượt |
| OpenSearch | 3 node, mỗi index 1 replica | Thêm node data | Nâng node lần lượt |
| LLM | Chuỗi dự phòng nhiều nhà cung cấp + circuit breaker; lỗi LLM thì hội thoại chuyển sang người | Thêm endpoint/nhà cung cấp | Model lớn hơn cho tác vụ khó |

```mermaid
flowchart TB
  CP["Control plane<br/>danh bạ tenant → cell, định tuyến"] --> C1
  CP --> CN["Cell 2 … Cell N"]
  subgraph C1["Cell 1 · ~10.000 tenant"]
    direction LR
    subgraph ZA["Zone A"]
      a1["App pods ×N"]; a2["PG shard 1 primary"]; a3["Kafka broker 1"]; a4["Redis master 1"]; a5["OpenSearch 1"]
    end
    subgraph ZB["Zone B"]
      b1["App pods ×N"]; b2["PG shard 1 standby"]; b3["Kafka broker 2"]; b4["Redis master 2"]; b5["OpenSearch 2"]
    end
    subgraph ZC["Zone C"]
      c1["App pods ×N"]; c2["PG shard 2 primary"]; c3["Kafka broker 3"]; c4["Redis master 3"]; c5["OpenSearch 3"]
    end
    a2 <-. đồng bộ .-> b2
  end
  C1 --> BK[("S3 + WAL backup<br/>sao chép sang vùng 2")]
```

Nguyên tắc viết code để đạt được bảng trên: không giữ trạng thái trong bộ nhớ dịch vụ; mọi bảng có `tenant_id` và truy vấn luôn kèm nó; mọi job và webhook idempotent; migration DB tương thích ngược (expand/contract) để triển khai không downtime; giới hạn tài nguyên theo tenant để một tenant không làm nghẽn tenant khác.

### 8.2 LLM không phụ thuộc nhà cung cấp

Agent không bao giờ gọi trực tiếp SDK của một LLM; mọi lời gọi đi qua LLM Gateway với một interface chung (`chat`, `stream`, `embed`) và các adapter. Hỗ trợ hai hướng Tuấn yêu cầu: mặc định LLM của VNPT, hoặc khách tự cắm LLM của mình.

- **Adapter:** VNPT (mặc định); OpenAI-compatible (phủ phần lớn nhà cung cấp và LLM tự host qua vLLM, Ollama); Anthropic; Google Gemini; Azure OpenAI; HTTP tùy biến (khai báo mapping request/response) cho API không chuẩn. Công khai chưa có tài liệu API LLM của VNPT AI (công ty ra mắt 18/12/2025, định hướng AI có chủ quyền – [VCCI](https://www.vcci.com.vn/tin-tuc/lap-cong-ty-vnpt-ai-buoc-di-chien-luoc-phat-trien-ai-co-chu-quyen-cua-vnpt)); LLM VNPT hiện chưa có, nên MVP tạo sẵn khung adapter VNPT (cấu hình, đăng ký, test giả lập) và chạy thật bằng adapter OpenAI-compatible; khi VNPT có API sẽ hoàn thiện adapter mà không sửa agent.
- **Khai báo khả năng từng model:** có tool calling gốc không, JSON mode, độ dài ngữ cảnh, embedding, vị trí máy chủ (VN hay nước ngoài), giá token.
- **Agent trung lập model:** công cụ mô tả bằng JSON Schema nội bộ rồi chuyển sang định dạng của từng nhà cung cấp; model không có tool calling gốc thì dùng chế độ xuất JSON có kiểm tra schema và thử lại. Prompt lưu trong registry theo họ model.
- **Định tuyến 3 cấp:** mặc định hệ thống (VNPT) → theo gói dịch vụ → theo tenant; trong mỗi cấp chọn riêng model cho từng loại tác vụ (hội thoại agent, phân loại, tóm tắt, embedding). Có chuỗi dự phòng khi lỗi hoặc quá thời gian.
- **Khách tự cắm LLM (BYO):** nhập endpoint, model, API key trong Agent Studio; key lưu trong Vault; nút "Kiểm tra" chạy kết nối + bộ eval tiếng Việt rút gọn và hiển thị điểm trước khi bật; hỗ trợ endpoint nội bộ khi triển khai on-premise.
- **Embedding đổi được:** mỗi vector lưu kèm tên model embedding; đổi model thì chạy job index lại nền, không gián đoạn.
- **Chốt chặn chung cho mọi nhà cung cấp:** che dữ liệu cá nhân, rate limit, đếm token và chi phí theo nhà cung cấp, log và eval chạy trên từng LLM được hỗ trợ.

```mermaid
flowchart LR
  AG["Agent Runtime"] --> GW
  subgraph GW["LLM Gateway"]
    g1["1. Che dữ liệu cá nhân"] --> g2["2. Định tuyến theo tenant, tác vụ"] --> g3["3. Dự phòng, circuit breaker"] --> g4["4. Đếm token, chi phí, log"]
  end
  GW --> P1["VNPT (khung adapter, chờ API)"]
  GW --> P2["LLM khách tự cắm"]
  GW --> P3["OpenAI-compatible (vLLM, Ollama…)"]
  GW --> P4["Anthropic, Gemini, Azure"]
```

## 9. Lộ trình MVP

MVP 15 tuần (tăng từ 12 tuần do thêm hạ tầng HA, LLM đa nhà cung cấp và Integration Hub cho tổng đài/SMS/email) chia 4 chặng, mỗi chặng kết thúc bằng bản demo chạy được và một pull request lớn để Tuấn duyệt. Agent để cuối vì nó cần dữ liệu lõi và kênh chat đã chạy ổn. Sơ đồ lộ trình ở ngay dưới danh sách.

1. **Chặng 0 – Nền tảng và hạ tầng HA (tuần 1–3):** repo GitHub, CI build Docker image; Docker Compose cho dev; Helm chart + cụm Kubernetes 3 zone; PostgreSQL + Citus có standby, Kafka, Redis Cluster; schema đa tenant + RLS; đăng nhập, vai trò, khung giao diện tiếng Việt.
2. **Chặng 1 – Lõi CRM (tuần 4–7):** M2 Khách hàng 360 + import Excel, M3 Lead/Pipeline Kanban, M5 Sản phẩm/Đơn hàng/Báo giá, M7 Task, tìm kiếm OpenSearch, dashboard cơ bản, nền tảng đồng ý (M13).
3. **Chặng 2 – Kênh, tích hợp và thanh toán (tuần 8–11):** M14 Integration Hub + ingest webhook qua Kafka; M4 Inbox (webchat, Zalo OA, Messenger); M15 Tổng đài (click-to-call, popup cuộc gọi đến, CDR) qua adapter SIP/webhook chung; M16 SMS qua adapter HTTP chung; M17 Email qua SMTP; M6 VNPay/MoMo/VietQR. Mọi adapter có chế độ giả lập.
4. **Chặng 3 – Agent và nghiệm thu tải (tuần 12–15):** LLM Gateway (adapter OpenAI-compatible chạy thật, khung adapter VNPT, khách tự cắm); M8 Agent Studio, A1–A4 dùng được công cụ gọi/SMS/email, hàng đợi duyệt, nhật ký, eval tiếng Việt; load test và kiểm thử failover theo mục 7; chạy thử với 2–3 shop.

```mermaid
gantt
  title Lộ trình MVP 15 tuần
  dateFormat  X
  axisFormat  T%s
  section MVP
  Chặng 0 · Nền tảng + HA (Docker, K8s, Kafka, Citus)  :c0, 0, 3
  Chặng 1 · Lõi CRM                                    :c1, after c0, 4
  Chặng 2 · Kênh, Integration Hub, thanh toán          :c2, after c1, 4
  Chặng 3 · Agent, LLM Gateway, load test + failover   :c3, after c2, 4
```

Mỗi hình thoi là một điểm duyệt: Tuấn xem demo và duyệt PR trước khi sang chặng tiếp theo.

**Sau MVP:** Giai đoạn 2 (khoảng tháng 4–5): M9 hỏi đáp dữ liệu, M10 Marketing, M11 Ticket, A5–A7, giao diện M13 đầy đủ. Giai đoạn 3 (khoảng tháng 6): M12 Shopee, TikTok Shop, hóa đơn điện tử.

**Tuấn cần chuẩn bị để tích hợp thật** (không chặn việc code, vì có giả lập):

- [ ] Zalo OA gói Tăng trưởng trở lên + ứng dụng trên Zalo for Developers (trước tuần 7)
- [ ] Facebook App + Fanpage test, xin quyền `pages_messaging` (trước tuần 7)
- [ ] Tài khoản sandbox VNPay và MoMo doanh nghiệp (trước tuần 8)
- [ ] API key LLM (Anthropic) cho môi trường dev (trước tuần 10)

## 10. Quyết định cần duyệt và rủi ro

Mỗi quyết định dưới đây đã có đề xuất; Tuấn chỉ cần đồng ý hoặc sửa trực tiếp trong bảng (hoặc comment).

| # | Câu hỏi | Đề xuất | Phương án khác |
| --- | --- | --- | --- |
| Q1 | Phân khúc ưu tiên của MVP | Bán lẻ đa kênh (B2C) | B2B / dịch vụ trước |
| Q2 | Phạm vi MVP | M1–M8, M14–M17 (cổng chung) + A1–A4 như mục 4, 5; 15 tuần | Thu nhỏ: bỏ M6 thanh toán, ra sớm hơn \~2 tuần |
| Q3 | Tech stack | NestJS + Next.js + PostgreSQL/Citus + Redis Cluster; Kafka, Docker, Kubernetes đã chốt (04/12) | Python FastAPI cho backend/agent |
| Q4 | "Hàng chục nghìn khách hàng" | Hiểu là hàng chục nghìn doanh nghiệp (tenant); thiết kế cho 50.000 | Nếu là hàng chục nghìn khách cuối của một doanh nghiệp thì kiến trúc vẫn dư, có thể đơn giản hóa |
| Q5 | LLM | Đã chốt (04/12): Gateway đa nhà cung cấp; khung adapter VNPT dựng sẵn, hoàn thiện khi VNPT có API; chạy thật bằng OpenAI-compatible; khách tự cắm được | — |
| Q6 | Mô hình triển khai | Cùng một Helm chart cho SaaS đa tenant và on-premise/private cloud | Chỉ SaaS |
| Q7 | Nơi đặt hạ tầng SaaS | VNPT Cloud (3 zone), dữ liệu ở Việt Nam | Cloud khác tại VN; Singapore cần thêm hồ sơ chuyển dữ liệu |
| Q8 | Repo GitHub | Đã có (04/12): repo `tuantm-qtdn/Agentic-CRM`, nhánh `main` + PR cho mỗi chặng | Repo có sẵn hoặc trong organization |

**Đã chốt ngày 04/12/2026:** tự build lõi CRM và dùng các thành phần hạ tầng mã nguồn mở (PostgreSQL/Citus, Kafka, Redis, OpenSearch, Keycloak), không fork CRM mã nguồn mở (Twenty, Odoo); bắt buộc Kafka, Docker, Kubernetes; LLM VNPT chưa có nên chỉ dựng khung adapter. Kiến trúc chi tiết nằm trong `docs/ARCHITECTURE.md`.

**Rủi ro chính:**

| Rủi ro | Ảnh hưởng | Giảm thiểu |
| --- | --- | --- |
| Agent trả lời sai giá/chính sách | Mất tiền, mất uy tín | Giá lấy từ DB, RAG chỉ trên kho kiến thức, eval tiếng Việt trong CI, mặc định "chỉ soạn nháp" |
| Chất lượng khác nhau giữa các LLM (VNPT, LLM khách cắm) | Agent yếu hoặc sai khi đổi model | Eval bắt buộc trước khi bật model; fallback JSON khi không có tool calling; giới hạn mức tự chủ theo điểm eval |
| LLM VNPT chưa có | Trễ adapter VNPT | Phát triển trên adapter OpenAI-compatible, viết adapter VNPT khi có tài liệu |
| Độ phức tạp vận hành (Citus, Kafka, K8s) | Chi phí và nhân sự DevOps | Ưu tiên dịch vụ managed của cloud; Helm + Terraform chuẩn; runbook và diễn tập failover |
| Zalo/Facebook đổi chính sách API hoặc chậm duyệt app | Trễ chặng 2 | Adapter tách biệt, webchat làm trước, chế độ giả lập |
| Vi phạm Luật BVDLCN | Phạt, mất niềm tin | Thiết kế theo mục 7, luật sư rà soát trước khi có khách thật |
| Một tenant lớn chiếm hết tài nguyên | Ảnh hưởng tenant khác | Hạn mức theo tenant, tách shard hoặc cell riêng |
| Chi phí LLM vượt doanh thu | Lỗ theo tenant | Ngân sách token theo tenant, model nhỏ cho tác vụ nhẹ, cache |
| Phạm vi phình ra | Trễ MVP | Chỉ làm M1–M8 và M14–M17 (mức cổng chung) trong 15 tuần, ý mới vào backlog |

**Nguồn:** [Salesforce – Agentic CRM](https://www.salesforce.com/nl/crm/what-is-crm/agentic-crm/) · [HubSpot – Agentic Customer Platform](https://www.hubspot.com/company-news/introducing-the-agentic-customer-platform) · [The Investor / Metric – TMĐT 2025](https://theinvestor.vn/online-retail-sales-in-vietnam-jump-35-to-over-16-bln-in-2025-report-d18140.html) · [Quasa – gói Zalo OA](https://quasa.io/vi/media/chon-goi-zalo-oa-the-nao-khi-api-chi-mo-tu-tang-truong) · [EY – NĐ 254/2026](https://www.ey.com/vi_vn/technical/tax/tax-and-law-updates/nghi-dinh-254-2026-nd-cp-ve-hoa-don-dien-tu-va-chung-tu-dien-tu) · [EY – NĐ 356/2025](https://www.ey.com/vi_vn/technical/tax/tax-and-law-updates/nghi-dinh-so-356-2025-nd-cp-quy-dinh-chi-tiet-mot-so-dieu-va-bien-phap-thi-hanh-luat-bao-ve-du-lieu-ca-nhan) · [PwC – quy định mới BVDLCN](https://www.pwc.com/vn/vn/publications/legal-news-brief/20260128-new-rules-personal-data-protection.html) · [MISA AMIS CRM](https://amis.misa.vn/crm/)
