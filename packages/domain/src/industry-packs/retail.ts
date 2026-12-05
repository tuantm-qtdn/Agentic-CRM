import type { IndustryPackFile } from './types';

// Nội dung gói "Bán lẻ chung" (tài liệu Gói ngành đã chốt 05/12). Dữ liệu mẫu nằm riêng, nạp ở bước sau.
export const retail: IndustryPackFile = {
  "key": "retail",
  "businessHours": { "mon": ["08:00", "21:00"], "tue": ["08:00", "21:00"], "wed": ["08:00", "21:00"], "thu": ["08:00", "21:00"], "fri": ["08:00", "21:00"], "sat": ["08:00", "21:00"], "sun": ["08:00", "21:00"] },
  "name": "Bán lẻ chung",
  "version": 1,
  "description": "Gói gốc cho shop bán lẻ online và tại cửa hàng. Ngành 'Khác' cũng dùng gói này.",
  "labels": {},
  "ui": {
    "home": "inbox"
  },
  "pipeline": {
    "name": "Bán hàng",
    "stages": [
      {
        "name": "Mới",
        "probability": 10,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Đã tư vấn",
        "probability": 30,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Đã báo giá",
        "probability": 50,
        "kind": "open",
        "rotDays": 10
      },
      {
        "name": "Đàm phán",
        "probability": 70,
        "kind": "open",
        "rotDays": 14
      },
      {
        "name": "Thắng",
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
      "Giá cao",
      "Hết hàng hoặc không có mẫu",
      "Chọn đối thủ",
      "Không liên lạc được",
      "Chưa có nhu cầu",
      "Khác"
    ],
    "lead_disqualified": [
      "Không liên lạc được",
      "Chưa có nhu cầu",
      "Sai thông tin hoặc spam",
      "Ngoài khu vực phục vụ",
      "Khác"
    ],
    "order_cancelled": [
      "Khách đổi ý",
      "Hết hàng",
      "Không liên lạc được",
      "Sai đơn",
      "Khách không nhận hàng",
      "Khác"
    ]
  },
  "leadSources": [
    {
      "code": "shopee",
      "label": "Shopee"
    },
    {
      "code": "tiktok",
      "label": "TikTok"
    },
    {
      "code": "facebook_ads",
      "label": "Quảng cáo Facebook"
    }
  ],
  "productCategories": [
    "Chăm sóc da",
    "Trang điểm",
    "Chăm sóc tóc",
    "Phụ kiện"
  ],
  "productKind": "Hàng hóa có SKU, tồn kho theo kho chi nhánh, đơn vị cái/chai/hộp.",
  "customFields": [
    {
      "entity": "contact",
      "key": "ngay_sinh",
      "label": "Ngày sinh",
      "type": "date"
    },
    {
      "entity": "contact",
      "key": "kenh_ua_thich",
      "label": "Kênh liên hệ ưa thích",
      "type": "select",
      "options": [
        "Zalo",
        "Messenger",
        "Gọi điện",
        "Email"
      ]
    },
    {
      "entity": "order",
      "key": "ma_van_don",
      "label": "Mã vận đơn",
      "type": "text"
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
      "key": "message",
      "name": "Nhắn tin",
      "appointment": false,
      "outcomes": [
        "Đã nhắn",
        "Khách đã trả lời"
      ],
      "remindBeforeMin": [
        15
      ]
    },
    {
      "key": "aftercare",
      "name": "Chăm sóc sau mua",
      "appointment": false,
      "outcomes": [
        "Hài lòng",
        "Có góp ý",
        "Muốn đổi trả",
        "Không liên lạc được"
      ],
      "remindBeforeMin": [
        60
      ]
    },
    {
      "key": "send_quote",
      "name": "Gửi báo giá",
      "appointment": false,
      "outcomes": [
        "Đã gửi"
      ],
      "remindBeforeMin": [
        30
      ]
    },
    {
      "key": "store_visit",
      "name": "Khách đến cửa hàng",
      "appointment": true,
      "durationMin": 30,
      "outcomes": [
        "Khách đến",
        "Không đến"
      ],
      "remindBeforeMin": [
        1440,
        120
      ]
    },
    {
      "key": "other",
      "name": "Khác",
      "appointment": false,
      "outcomes": [],
      "remindBeforeMin": [
        15
      ]
    }
  ],
  "conversationLabels": [
    "Hỏi giá",
    "Hỏi còn hàng",
    "Đặt hàng",
    "Chờ chuyển khoản",
    "Đổi trả",
    "Khiếu nại"
  ],
  "cannedResponses": [
    {
      "shortcut": "chao",
      "title": "Chào khách",
      "content": "Dạ em chào {ten_khach}, em là {ten_nhan_vien} của shop ạ. Chị/anh cần em tư vấn sản phẩm nào ạ?"
    },
    {
      "shortcut": "ck",
      "title": "Gửi thông tin chuyển khoản",
      "content": "Dạ đơn của mình tổng {tong_tien}, chị/anh quét mã QR này để chuyển khoản giúp em ạ: {link_thanh_toan}"
    },
    {
      "shortcut": "ship",
      "title": "Phí giao hàng",
      "content": "Dạ shop miễn phí giao hàng cho đơn từ 500.000đ, đơn nhỏ hơn phí 30.000đ nội thành ạ."
    },
    {
      "shortcut": "doitra",
      "title": "Chính sách đổi trả",
      "content": "Dạ shop hỗ trợ đổi trả trong 7 ngày nếu sản phẩm còn nguyên tem, chưa sử dụng ạ."
    }
  ],
  "knowledgeDocs": [
    {
      "title": "Chính sách đổi trả",
      "content": "Đổi trả trong 7 ngày kể từ ngày nhận hàng nếu sản phẩm còn nguyên tem, chưa sử dụng. Lỗi do nhà sản xuất thì shop chịu phí vận chuyển hai chiều."
    },
    {
      "title": "Giao hàng",
      "content": "Nội thành giao trong 1–2 ngày, tỉnh 2–4 ngày. Miễn phí giao hàng cho đơn từ 500.000đ; đơn nhỏ hơn phí 30.000đ nội thành, 40.000đ ngoại tỉnh. Có nhận thanh toán khi nhận hàng."
    },
    {
      "title": "Thanh toán",
      "content": "Chuyển khoản qua mã QR VietQR trên đơn, hoặc thanh toán khi nhận hàng. Shop không nhận đặt cọc qua tài khoản cá nhân."
    },
    {
      "title": "Hàng chính hãng",
      "content": "Toàn bộ sản phẩm nhập chính hãng, có hóa đơn. Khách cần hóa đơn VAT báo shop khi đặt hàng."
    },
    {
      "title": "Tích điểm và hạng khách",
      "content": "Mỗi 100.000đ được 1 điểm. Khách đạt tổng mua 5 triệu đồng trong 12 tháng lên hạng Vàng, giảm 5% mọi đơn."
    }
  ],
  "workflowTemplates": [
    "welcome_new_contact",
    "unanswered_message",
    "thank_after_payment",
    "followup_3_days",
    "birthday_greeting",
    "win_back_60_days"
  ],
  "reports": [
    "doanh_thu_theo_kenh",
    "san_pham_ban_chay",
    "khach_mua_lai",
    "don_cho_thu_tien"
  ]
};
