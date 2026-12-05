import type { IndustryPackFile } from './types';

// Nội dung gói "Bất động sản" (tài liệu Gói ngành đã chốt 05/12). Dữ liệu mẫu nằm riêng, nạp ở bước sau.
export const realEstate: IndustryPackFile = {
  "key": "real_estate",
  "productView": { "mode": "units", "unitWord": "căn", "attributes": [{ "key": "project", "label": "Dự án", "from": "category" }, { "key": "area", "label": "Diện tích", "from": "description", "pattern": "(\\d+(?:[.,]\\d+)?\\s*m²)" }, { "key": "direction", "label": "Hướng", "from": "description", "pattern": "hướng\\s+([^,.;]+)" }] },
  "businessHours": { "mon": ["08:00", "18:00"], "tue": ["08:00", "18:00"], "wed": ["08:00", "18:00"], "thu": ["08:00", "18:00"], "fri": ["08:00", "18:00"], "sat": ["08:00", "18:00"], "sun": ["08:00", "18:00"] },
  "name": "Bất động sản",
  "version": 1,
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
  "productKind": "Mỗi căn, lô là một sản phẩm tồn kho đúng 1 (track_stock = true, unit = 'căn'). Trạng thái lấy từ tồn và giữ chỗ: Còn, Đang giữ chỗ (có hạn, hết hạn tự trả), Đã cọc, Đã bán (Q2). Thuộc tính căn lưu ở description hoặc trường tùy chỉnh sản phẩm khi K3 hỗ trợ entity product.",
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
  "customFields": [
    {
      "entity": "lead",
      "key": "ngan_sach",
      "label": "Ngân sách (tỷ đồng)",
      "type": "number"
    },
    {
      "entity": "lead",
      "key": "khu_vuc",
      "label": "Khu vực quan tâm",
      "type": "multiselect",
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
      "options": [
        "Căn hộ",
        "Nhà phố",
        "Đất nền",
        "Shophouse"
      ]
    },
    {
      "entity": "lead",
      "key": "muc_dich",
      "label": "Mục đích",
      "type": "select",
      "options": [
        "Để ở",
        "Đầu tư cho thuê",
        "Đầu tư lướt sóng"
      ]
    },
    {
      "entity": "lead",
      "key": "so_phong_ngu",
      "label": "Số phòng ngủ mong muốn",
      "type": "select",
      "options": [
        "1",
        "2",
        "3",
        "4+"
      ]
    },
    {
      "entity": "lead",
      "key": "can_vay",
      "label": "Cần vay ngân hàng",
      "type": "boolean"
    },
    {
      "entity": "deal",
      "key": "ma_can",
      "label": "Mã căn đang giữ",
      "type": "text"
    },
    {
      "entity": "deal",
      "key": "han_giu_cho",
      "label": "Hạn giữ chỗ",
      "type": "date"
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
