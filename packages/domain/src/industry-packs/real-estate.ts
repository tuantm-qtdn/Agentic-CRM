import type { IndustryPackFile } from './types';

// Nội dung gói "Bất động sản" (tài liệu Gói ngành đã chốt 05/12). Dữ liệu mẫu nằm riêng, nạp ở bước sau.
export const realEstate: IndustryPackFile = {
  "key": "real_estate",
  // BĐS 2: thuộc tính căn lấy từ dự án, block, tầng và trường căn chuẩn (không còn tách chữ từ mô tả)
  "productView": { "mode": "units", "unitWord": "căn", "attributes": [
    { "key": "project", "label": "Dự án", "from": "project" },
    { "key": "block", "label": "Block", "from": "block" },
    { "key": "floor", "label": "Tầng", "from": "floor" },
    { "key": "loai_can", "label": "Loại căn", "from": "custom", "field": "loai_can" },
    { "key": "area", "label": "DT thông thủy", "from": "custom", "field": "dt_thong_thuy", "suffix": " m²" },
    { "key": "direction", "label": "Hướng ban công", "from": "custom", "field": "huong_ban_cong" }
  ] },
  "businessHours": { "mon": ["08:00", "18:00"], "tue": ["08:00", "18:00"], "wed": ["08:00", "18:00"], "thu": ["08:00", "18:00"], "fri": ["08:00", "18:00"], "sat": ["08:00", "18:00"], "sun": ["08:00", "18:00"] },
  "name": "Bất động sản",
  "version": 4,
  "description": "Sàn, đại lý phân phối căn hộ, đất nền: lead từ quảng cáo, dẫn khách xem nhà, giữ chỗ, đặt cọc.",
  "labels": {
    "products": "Căn, lô",
    "deals": "Giao dịch",
    "orders": "Hợp đồng, đặt cọc"
  },
  "ui": {
    "home": "pipeline"
  },
  "pipeline": {
    "name": "Giao dịch",
    "stages": [
      {
        "name": "Lead mới",
        "probability": 5,
        "kind": "open",
        "rotDays": 2
      },
      {
        "name": "Đã liên hệ",
        "probability": 15,
        "kind": "open",
        "rotDays": 5
      },
      {
        "name": "Gửi thông tin dự án",
        "probability": 25,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Đi xem nhà",
        "probability": 45,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Giữ chỗ",
        "probability": 65,
        "kind": "open",
        "rotDays": 3
      },
      {
        "name": "Đặt cọc",
        "probability": 85,
        "kind": "open",
        "rotDays": 14
      },
      {
        "name": "Ký hợp đồng",
        "probability": 100,
        "kind": "won"
      },
      {
        "name": "Thua",
        "probability": 0,
        "kind": "lost"
      }
    ]
  },
  "salesReasons": {
    "deal_lost": [
      "Không đủ tài chính, vay không được",
      "Chọn dự án khác",
      "Không ưng vị trí, hướng",
      "Giá cao so với kỳ vọng",
      "Hết giỏ hàng phù hợp",
      "Không liên lạc được",
      "Khác"
    ],
    "lead_disqualified": [
      "Không liên lạc được",
      "Môi giới khác, không phải khách thật",
      "Ngân sách quá thấp",
      "Sai thông tin hoặc spam",
      "Khác"
    ],
    "order_cancelled": [
      "Khách hủy cọc",
      "Không đủ điều kiện vay",
      "Chủ đầu tư thay đổi chính sách",
      "Khác"
    ]
  },
  "leadSources": [
    {
      "code": "facebook_ads",
      "label": "Quảng cáo Facebook"
    },
    {
      "code": "google_ads",
      "label": "Quảng cáo Google"
    },
    {
      "code": "listing_site",
      "label": "Trang rao vặt BĐS"
    },
    {
      "code": "event",
      "label": "Sự kiện mở bán"
    },
    {
      "code": "broker",
      "label": "Môi giới cộng tác"
    }
  ],
  "productCategories": [
    "Dự án Sky Garden",
    "Dự án Riverside Park"
  ],
  "productKind": "Mỗi căn, lô là một sản phẩm tồn kho đúng 1 (track_stock = true, unit = 'căn'), gắn dự án, block, tầng (BĐS 2). Trạng thái cấu hình được: tự động theo tồn và giữ chỗ (Còn, Đang giữ chỗ, Đã cọc, Đã ký HĐMB) cộng trạng thái đặt tay (Chưa mở bán, Booking, Đã bàn giao, Chủ đầu tư khoá). Thông tin căn là trường tùy chỉnh sản phẩm của gói.",
  "unitHold": {
    "defaultHoldHours": 48,
    "maxHoldsPerSales": 3,
    "autoReleaseOnExpire": true
  },
  "leadOwnershipProtection": {
    "enabled": true,
    "days": 30,
    "note": "Khách đã có sale phụ trách trong 30 ngày thì lead trùng giao thẳng cho sale đó"
  },
  "privacy": {
    "note": "Số CCCD, địa chỉ thường trú, ảnh giấy tờ, thu nhập của người mua là dữ liệu cá nhân (Nghị định 13/2023, Luật 91/2025/QH15). Trường nhạy cảm chỉ vai trò được cấp xem, mỗi lần xem ghi nhật ký, không gửi vào AI.",
    "aiRule": "Trợ lý AI không cam kết pháp lý, lợi nhuận hay giá ngoài bảng giá; không hỏi hoặc nhắc số CCCD, thu nhập của khách; câu hỏi về sổ hồng, người nước ngoài mua nhà chuyển chuyên viên.",
    "sensitiveRoles": ["sales"]
  },
  // K1: kế toán xem được giao dịch để điền trường được giao đích danh (số tiền cọc, ngân hàng giải ngân...)
  "extraPermissions": { "accountant": ["deal:read"] },
  "customFields": [
  {
    "entity": "product",
    "key": "loai_can",
    "label": "Loại căn",
    "type": "select",
    "group": "Thông tin căn",
    "options": [
      "Studio",
      "1PN",
      "1PN+",
      "2PN",
      "3PN",
      "Duplex",
      "Penthouse",
      "Shophouse",
      "Nhà phố",
      "Biệt thự",
      "Đất nền"
    ]
  },
  {
    "entity": "product",
    "key": "so_phong_ngu",
    "label": "Số phòng ngủ",
    "type": "number",
    "group": "Thông tin căn",
    "min": 0,
    "max": 20
  },
  {
    "entity": "product",
    "key": "so_wc",
    "label": "Số WC",
    "type": "number",
    "group": "Thông tin căn",
    "min": 0,
    "max": 20
  },
  {
    "entity": "product",
    "key": "dt_tim_tuong",
    "label": "Diện tích tim tường (m²)",
    "type": "number",
    "group": "Thông tin căn",
    "min": 0,
    "max": 100000
  },
  {
    "entity": "product",
    "key": "dt_thong_thuy",
    "label": "Diện tích thông thủy (m²)",
    "type": "number",
    "group": "Thông tin căn",
    "min": 0,
    "max": 100000,
    "help": "Diện tích ghi trên sổ hồng, dùng tính đơn giá/m²"
  },
  {
    "entity": "product",
    "key": "huong_cua",
    "label": "Hướng cửa",
    "type": "select",
    "group": "Thông tin căn",
    "options": [
      "Đông",
      "Tây",
      "Nam",
      "Bắc",
      "Đông Nam",
      "Đông Bắc",
      "Tây Nam",
      "Tây Bắc"
    ]
  },
  {
    "entity": "product",
    "key": "huong_ban_cong",
    "label": "Hướng ban công",
    "type": "select",
    "group": "Thông tin căn",
    "options": [
      "Đông",
      "Tây",
      "Nam",
      "Bắc",
      "Đông Nam",
      "Đông Bắc",
      "Tây Nam",
      "Tây Bắc"
    ]
  },
  {
    "entity": "product",
    "key": "view",
    "label": "View",
    "type": "multiselect",
    "group": "Thông tin căn",
    "options": [
      "Sông",
      "Hồ",
      "Công viên",
      "Hồ bơi",
      "Nội khu",
      "Thành phố",
      "Đường lớn",
      "Biển"
    ]
  },
  {
    "entity": "product",
    "key": "gia_truoc_vat",
    "label": "Giá trước VAT (₫)",
    "type": "money",
    "group": "Giá",
    "min": 0
  },
  {
    "entity": "product",
    "key": "tien_vat",
    "label": "VAT (₫)",
    "type": "money",
    "group": "Giá",
    "min": 0,
    "help": "Thuế VAT 10% tính trên giá trước VAT (đã trừ tiền sử dụng đất nếu chủ đầu tư tách)"
  },
  {
    "entity": "product",
    "key": "phi_bao_tri",
    "label": "Phí bảo trì 2% (₫)",
    "type": "money",
    "group": "Giá",
    "min": 0
  },
  {
    "entity": "product",
    "key": "don_gia_m2",
    "label": "Đơn giá/m² thông thủy (₫)",
    "type": "formula",
    "group": "Giá",
    "formula": "gia_truoc_vat / dt_thong_thuy",
    "help": "Tự tính: giá trước VAT chia diện tích thông thủy"
  },
  {
    "entity": "product",
    "key": "dt_dat",
    "label": "Diện tích đất (m²)",
    "type": "number",
    "group": "Đất nền",
    "min": 0,
    "max": 1000000
  },
  {
    "entity": "product",
    "key": "mat_tien",
    "label": "Mặt tiền (m)",
    "type": "number",
    "group": "Đất nền",
    "min": 0,
    "max": 1000
  },
  {
    "entity": "product",
    "key": "lo_gioi",
    "label": "Lộ giới (m)",
    "type": "number",
    "group": "Đất nền",
    "min": 0,
    "max": 200
  },
  {
    "entity": "project",
    "key": "ngan_hang_bao_lanh",
    "label": "Ngân hàng bảo lãnh",
    "type": "text",
    "group": "Pháp lý, tài chính",
    "maxLength": 100
  },
  {
    "entity": "project",
    "key": "ngan_hang_ho_tro_vay",
    "label": "Ngân hàng hỗ trợ vay",
    "type": "multiselect",
    "group": "Pháp lý, tài chính",
    "options": [
      "Vietcombank",
      "BIDV",
      "VietinBank",
      "Techcombank",
      "MB",
      "VPBank",
      "ACB",
      "Sacombank"
    ]
  },
  {
    "entity": "project",
    "key": "quy_mo",
    "label": "Quy mô",
    "type": "text",
    "group": "Tổng quan",
    "maxLength": 200,
    "help": "Ví dụ: 2 block, 25 tầng, 1.200 căn"
  },
  {
    "entity": "project",
    "key": "tien_ich",
    "label": "Tiện ích nổi bật",
    "type": "textarea",
    "group": "Tổng quan",
    "maxLength": 1000
  },
  {
    "entity": "transaction",
    "key": "so_hd_dat_coc",
    "label": "Số hợp đồng đặt cọc",
    "type": "text",
    "group": "Hợp đồng",
    "maxLength": 60
  },
  {
    "entity": "transaction",
    "key": "so_hdmb",
    "label": "Số HĐMB",
    "type": "text",
    "group": "Hợp đồng",
    "maxLength": 60
  },
  {
    "entity": "transaction",
    "key": "ngay_ky_hdmb",
    "label": "Ngày ký HĐMB",
    "type": "date",
    "group": "Hợp đồng"
  },
  {
    "entity": "transaction",
    "key": "ngan_hang_vay",
    "label": "Ngân hàng cho vay",
    "type": "select",
    "group": "Tài chính",
    "options": ["Không vay", "Vietcombank", "BIDV", "VietinBank", "Techcombank", "MB", "VPBank", "ACB", "Sacombank", "Khác"]
  },
  {
    "entity": "transaction",
    "key": "so_tien_vay",
    "label": "Số tiền vay",
    "type": "money",
    "group": "Tài chính"
  },
  {
    "entity": "transaction",
    "key": "nguon_khach",
    "label": "Nguồn khách",
    "type": "select",
    "group": "Khác",
    "options": ["Tự tìm", "Marketing công ty", "Cộng tác viên", "Khách cũ giới thiệu", "Sự kiện mở bán"]
  },
    {
      "entity": "lead",
      "key": "ngan_sach",
      "label": "Ngân sách (tỷ đồng)",
      "type": "number",
      "group": "Nhu cầu",
      "min": 0,
      "max": 1000,
      "help": "Tổng ngân sách khách có thể chi, tính bằng tỷ đồng, ví dụ 3,5"
    },
    {
      "entity": "lead",
      "key": "khu_vuc",
      "label": "Khu vực quan tâm",
      "type": "multiselect",
      "group": "Nhu cầu",
      "options": [
        "Thủ Đức",
        "Quận 7",
        "Bình Thạnh",
        "Quận 2 cũ",
        "Nhà Bè"
      ]
    },
    {
      "entity": "lead",
      "key": "loai_hinh",
      "label": "Loại hình",
      "type": "select",
      "group": "Nhu cầu",
      "options": [
        "Căn hộ",
        "Nhà phố",
        "Đất nền",
        "Shophouse"
      ]
    },
    {
      "entity": "lead",
      "key": "so_phong_ngu",
      "label": "Số phòng ngủ mong muốn",
      "type": "select",
      "group": "Nhu cầu",
      "options": [
        "1",
        "2",
        "3",
        "4+"
      ]
    },
    {
      "entity": "lead",
      "key": "huong_mong_muon",
      "label": "Hướng mong muốn",
      "type": "multiselect",
      "group": "Nhu cầu",
      "options": [
        "Đông",
        "Tây",
        "Nam",
        "Bắc",
        "Đông Nam",
        "Đông Bắc",
        "Tây Nam",
        "Tây Bắc"
      ]
    },
    {
      "entity": "lead",
      "key": "muc_dich",
      "label": "Mục đích",
      "type": "select",
      "group": "Nhu cầu",
      "options": [
        "Để ở",
        "Đầu tư cho thuê",
        "Đầu tư lướt sóng"
      ]
    },
    {
      "entity": "lead",
      "key": "thoi_diem_mua",
      "label": "Dự định mua",
      "type": "select",
      "group": "Nhu cầu",
      "options": [
        "Trong 1 tháng",
        "1–3 tháng",
        "3–6 tháng",
        "Trên 6 tháng"
      ]
    },
    {
      "entity": "lead",
      "key": "can_quan_tam",
      "label": "Căn quan tâm",
      "type": "ref",
      "refEntity": "product",
      "group": "Nhu cầu",
      "help": "Căn khách hỏi hoặc sale gợi ý; chuyển sang giao dịch sẽ chép theo"
    },
    {
      "entity": "lead",
      "key": "can_vay",
      "label": "Cần vay ngân hàng",
      "type": "boolean",
      "group": "Tài chính"
    },
    {
      "entity": "lead",
      "key": "thu_nhap_thang",
      "label": "Thu nhập hằng tháng (₫)",
      "type": "money",
      "group": "Tài chính",
      "sensitive": true,
      "min": 0,
      "help": "Để ước tính khả năng vay. Trường nhạy cảm: AI không đọc"
    },
    {
      "entity": "deal",
      "key": "ma_can",
      "label": "Mã căn đang giữ",
      "type": "text",
      "group": "Căn giao dịch",
      "maxLength": 40
    },
    {
      "entity": "deal",
      "key": "can_quan_tam",
      "label": "Căn giao dịch",
      "type": "ref",
      "refEntity": "product",
      "group": "Căn giao dịch"
    },
    {
      "entity": "deal",
      "key": "han_giu_cho",
      "label": "Hạn giữ chỗ",
      "type": "date",
      "group": "Căn giao dịch"
    },
    {
      "entity": "deal",
      "key": "nguoi_dan_xem",
      "label": "Người dẫn xem nhà",
      "type": "user",
      "group": "Căn giao dịch"
    },
    {
      "entity": "deal",
      "key": "cccd_nguoi_mua",
      "label": "Số CCCD người mua",
      "type": "text",
      "group": "Người mua",
      "sensitive": true,
      "maxLength": 12,
      "requiredAt": [
        "Đặt cọc"
      ],
      "help": "12 số trên căn cước. Bắt buộc từ bước Đặt cọc"
    },
    {
      "entity": "deal",
      "key": "ngay_cap_cccd",
      "label": "Ngày cấp CCCD",
      "type": "date",
      "group": "Người mua",
      "sensitive": true
    },
    {
      "entity": "deal",
      "key": "dia_chi_thuong_tru",
      "label": "Địa chỉ thường trú",
      "type": "textarea",
      "group": "Người mua",
      "sensitive": true,
      "maxLength": 300
    },
    {
      "entity": "deal",
      "key": "anh_cccd",
      "label": "Ảnh CCCD hai mặt",
      "type": "file",
      "group": "Người mua",
      "sensitive": true
    },
    {
      "entity": "deal",
      "key": "nguoi_dong_so_huu",
      "label": "Người đồng sở hữu",
      "type": "text",
      "group": "Người mua",
      "maxLength": 200,
      "help": "Vợ/chồng hoặc người cùng đứng tên"
    },
    {
      "entity": "deal",
      "key": "hinh_thuc_thanh_toan",
      "label": "Hình thức thanh toán",
      "type": "select",
      "group": "Tài chính",
      "options": [
        "Theo tiến độ",
        "Thanh toán nhanh",
        "Vay ngân hàng"
      ]
    },
    {
      "entity": "deal",
      "key": "ngan_hang_vay",
      "label": "Ngân hàng cho vay",
      "type": "text",
      "group": "Tài chính",
      "maxLength": 100
    },
    {
      "entity": "deal",
      "key": "so_tien_vay",
      "label": "Số tiền vay (₫)",
      "type": "money",
      "group": "Tài chính",
      "min": 0
    },
    {
      "entity": "deal",
      "key": "tien_coc",
      "label": "Tiền đặt cọc (₫)",
      "type": "money",
      "group": "Tài chính",
      "min": 0,
      "requiredAt": [
        "Đặt cọc"
      ]
    },
    {
      "entity": "deal",
      "key": "tien_coc_va_von_tu_co",
      "label": "Vốn tự có (₫)",
      "type": "money",
      "group": "Tài chính",
      "min": 0
    },
    {
      "entity": "deal",
      "key": "ty_le_vay",
      "label": "Tỷ lệ vay trên tổng vốn (%)",
      "type": "formula",
      "group": "Tài chính",
      "formula": "so_tien_vay / (so_tien_vay + tien_coc_va_von_tu_co) * 100",
      "help": "Tự tính: số tiền vay ÷ (vay + vốn tự có)"
    },
    {
      "entity": "appointment",
      "key": "can_di_xem",
      "label": "Căn đi xem",
      "type": "ref",
      "refEntity": "product",
      "group": "Đi xem nhà"
    },
    {
      "entity": "appointment",
      "key": "diem_hen",
      "label": "Điểm hẹn",
      "type": "select",
      "group": "Đi xem nhà",
      "options": [
        "Nhà mẫu dự án",
        "Văn phòng sàn",
        "Tại căn"
      ]
    },
    {
      "entity": "appointment",
      "key": "khach_danh_gia",
      "label": "Khách đánh giá sau khi xem",
      "type": "select",
      "group": "Đi xem nhà",
      "options": [
        "Rất thích",
        "Cân nhắc",
        "Không hợp"
      ],
      "requiredAt": [
        "done"
      ]
    }
  ],
  "taskTypes": [
    {
      "key": "call",
      "name": "Gọi điện",
      "appointment": false,
      "outcomes": [
        "Nghe máy",
        "Không nghe",
        "Hẹn gọi lại",
        "Sai số"
      ],
      "remindBeforeMin": [
        15
      ]
    },
    {
      "key": "send_pricelist",
      "name": "Gửi bảng giá, chính sách",
      "appointment": false,
      "outcomes": [
        "Đã gửi"
      ],
      "remindBeforeMin": [
        30
      ]
    },
    {
      "key": "site_visit",
      "name": "Dẫn khách xem nhà",
      "appointment": true,
      "durationMin": 90,
      "outcomes": [
        "Khách đến",
        "Không đến",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        1440,
        120
      ]
    },
    {
      "key": "hold_expiry",
      "name": "Nhắc hạn giữ chỗ",
      "appointment": false,
      "outcomes": [
        "Khách cọc",
        "Gia hạn",
        "Trả căn"
      ],
      "remindBeforeMin": [
        240
      ]
    },
    {
      "key": "payment_installment",
      "name": "Nhắc đợt thanh toán",
      "appointment": false,
      "outcomes": [
        "Đã thanh toán",
        "Xin lùi hạn"
      ],
      "remindBeforeMin": [
        4320
      ]
    },
    {
      "key": "contract_signing",
      "name": "Ký hợp đồng",
      "appointment": true,
      "durationMin": 60,
      "outcomes": [
        "Đã ký",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        1440
      ]
    }
  ],
  "conversationLabels": [
    "Hỏi giá",
    "Xin bảng giá",
    "Hẹn xem nhà",
    "Hỏi vay",
    "Hỏi pháp lý",
    "Giữ chỗ"
  ],
  "cannedResponses": [
    {
      "shortcut": "chao",
      "title": "Chào khách",
      "content": "Dạ em chào {ten_khach}, em là {ten_nhan_vien}, chuyên viên tư vấn dự án. Anh/chị đang tìm căn để ở hay đầu tư ạ?"
    },
    {
      "shortcut": "banggia",
      "title": "Gửi bảng giá",
      "content": "Dạ em gửi anh/chị bảng giá và chính sách thanh toán mới nhất của dự án. Giá có thể thay đổi theo đợt mở bán, em cập nhật ngay khi có thay đổi ạ."
    },
    {
      "shortcut": "xemnha",
      "title": "Mời xem nhà mẫu",
      "content": "Dạ anh/chị sắp xếp được thời gian nào trong tuần để em đón đi xem nhà mẫu và vị trí thực tế ạ? Em giữ lịch trước cho mình."
    },
    {
      "shortcut": "giucho",
      "title": "Xác nhận giữ chỗ",
      "content": "Dạ căn {ma_can} đang được giữ cho anh/chị tới {han_giu_cho}. Sau thời gian này căn sẽ mở lại cho khách khác ạ."
    }
  ],
  "knowledgeDocs": [
    {
      "title": "Dự án Sky Garden (mẫu)",
      "content": "Căn hộ 2 block, 25 tầng, khu Thủ Đức. Loại căn 1PN (50m²), 2PN (68–75m²), 3PN (95m²). Bàn giao hoàn thiện cơ bản. Đây là dự án giả lập cho dữ liệu mẫu; chủ shop thay bằng dự án thật."
    },
    {
      "title": "Chính sách thanh toán (mẫu)",
      "content": "Đặt cọc 50 triệu đồng giữ căn. Đợt 1: 15% trong 7 ngày sau cọc; các đợt tiếp theo mỗi 3 tháng 10%; 30% khi nhận nhà. Ngân hàng hỗ trợ vay tối đa 70%."
    },
    {
      "title": "Giữ chỗ",
      "content": "Giữ chỗ miễn phí trong 48 giờ, mỗi chuyên viên giữ tối đa 3 căn cùng lúc. Hết hạn mà khách chưa cọc thì căn tự mở lại."
    },
    {
      "title": "Pháp lý",
      "content": "Trợ lý AI chỉ trả lời thông tin pháp lý đã có trong tài liệu dự án; câu hỏi cụ thể về sổ hồng, quyền sở hữu người nước ngoài thì chuyển chuyên viên."
    }
  ],
  "workflowTemplates": [
    "lead_round_robin",
    "unanswered_message",
    "deal_two_level_approval",
    "birthday_greeting"
  ],
  "reports": [
    "gio_hang_con",
    "ty_le_xem_nha_ra_coc",
    "lead_theo_nguon",
    "doanh_so_theo_sale"
  ]
};
