import type { IndustryPackFile } from './types';

// Nội dung gói "Spa và làm đẹp" (tài liệu Gói ngành đã chốt 05/12). Dữ liệu mẫu nằm riêng, nạp ở bước sau.
export const spa: IndustryPackFile = {
  "key": "spa",
  "businessHours": { "mon": ["09:00", "21:00"], "tue": ["09:00", "21:00"], "wed": ["09:00", "21:00"], "thu": ["09:00", "21:00"], "fri": ["09:00", "21:00"], "sat": ["09:00", "21:00"], "sun": ["09:00", "21:00"] },
  "name": "Spa và làm đẹp",
  "version": 1,
  "description": "Spa, thẩm mỹ không xâm lấn, nail, gội đầu dưỡng sinh: bán dịch vụ theo lịch hẹn và gói liệu trình.",
  "labels": {
    "products": "Dịch vụ và sản phẩm",
    "deals": "Cơ hội bán gói"
  },
  "ui": {
    "home": "calendar",
    "calendarColumns": "staff"
  },
  "pipeline": {
    "name": "Bán gói liệu trình",
    "stages": [
      {
        "name": "Hỏi giá",
        "probability": 10,
        "kind": "open",
        "rotDays": 3
      },
      {
        "name": "Đã tư vấn",
        "probability": 25,
        "kind": "open",
        "rotDays": 5
      },
      {
        "name": "Đặt lịch trải nghiệm",
        "probability": 45,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Đã trải nghiệm",
        "probability": 65,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Mua gói",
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
      "Giá gói cao",
      "Chưa thấy hiệu quả sau buổi trải nghiệm",
      "Xa nhà, khó sắp xếp lịch",
      "Chọn spa khác",
      "Không liên lạc được",
      "Khác"
    ],
    "lead_disqualified": [
      "Không liên lạc được",
      "Chỉ hỏi giá cho biết",
      "Sai thông tin hoặc spam",
      "Ngoài khu vực phục vụ",
      "Khác"
    ],
    "order_cancelled": [
      "Khách hủy lịch",
      "Khách không đến",
      "Sai dịch vụ",
      "Khác"
    ]
  },
  "leadSources": [
    {
      "code": "facebook_ads",
      "label": "Quảng cáo Facebook"
    },
    {
      "code": "tiktok",
      "label": "TikTok"
    },
    {
      "code": "walk_in",
      "label": "Khách vãng lai"
    }
  ],
  "productCategories": [
    "Chăm sóc da mặt",
    "Trị liệu",
    "Body và thư giãn",
    "Gói liệu trình",
    "Mỹ phẩm bán lẻ"
  ],
  "productKind": "Dịch vụ không theo dõi tồn kho, có thời lượng phút (durationMin) để tính lịch; gói liệu trình có số buổi (sessions); mỹ phẩm bán lẻ có tồn kho. Trừ buổi trong gói là việc của giai đoạn 2, nhưng lưu sẵn sessions.",
  "customFields": [
    {
      "entity": "contact",
      "key": "ngay_sinh",
      "label": "Ngày sinh",
      "type": "date"
    },
    {
      "entity": "contact",
      "key": "loai_da",
      "label": "Loại da",
      "type": "select",
      "options": [
        "Da dầu",
        "Da khô",
        "Da hỗn hợp",
        "Da thường",
        "Da nhạy cảm"
      ]
    },
    {
      "entity": "contact",
      "key": "van_de_da",
      "label": "Vấn đề da",
      "type": "multiselect",
      "options": [
        "Mụn",
        "Thâm",
        "Nám, tàn nhang",
        "Lỗ chân lông to",
        "Lão hóa",
        "Khô ráp"
      ]
    },
    {
      "entity": "contact",
      "key": "di_ung",
      "label": "Dị ứng, lưu ý sức khỏe",
      "type": "text",
      "sensitive": true
    },
    {
      "entity": "contact",
      "key": "ktv_ua_thich",
      "label": "Kỹ thuật viên ưa thích",
      "type": "text"
    },
    {
      "entity": "deal",
      "key": "goi_quan_tam",
      "label": "Gói quan tâm",
      "type": "text"
    }
  ],
  "taskTypes": [
    {
      "key": "service_booking",
      "name": "Lịch dịch vụ",
      "appointment": true,
      "durationMin": 60,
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
      "key": "trial_booking",
      "name": "Lịch trải nghiệm",
      "appointment": true,
      "durationMin": 75,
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
      "key": "course_session",
      "name": "Buổi liệu trình",
      "appointment": true,
      "durationMin": 60,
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
      "key": "aftercare_call",
      "name": "Gọi hỏi thăm sau liệu trình",
      "appointment": false,
      "outcomes": [
        "Da ổn",
        "Có phản ứng, cần xử lý",
        "Không liên lạc được"
      ],
      "remindBeforeMin": [
        60
      ]
    },
    {
      "key": "next_session_reminder",
      "name": "Nhắc buổi kế",
      "appointment": false,
      "outcomes": [
        "Đã đặt lịch",
        "Hẹn sau",
        "Không liên lạc được"
      ],
      "remindBeforeMin": [
        60
      ]
    },
    {
      "key": "call",
      "name": "Gọi điện",
      "appointment": false,
      "outcomes": [
        "Nghe máy",
        "Không nghe",
        "Hẹn gọi lại"
      ],
      "remindBeforeMin": [
        15
      ]
    }
  ],
  "conversationLabels": [
    "Hỏi giá",
    "Đặt lịch",
    "Dời lịch",
    "Báo giá liệu trình",
    "Phản ứng sau dịch vụ",
    "Khiếu nại"
  ],
  "cannedResponses": [
    {
      "shortcut": "chao",
      "title": "Chào khách",
      "content": "Dạ em chào {ten_khach}, em là {ten_nhan_vien} bên spa ạ. Chị đang quan tâm dịch vụ nào để em tư vấn kỹ hơn ạ?"
    },
    {
      "shortcut": "lich",
      "title": "Xác nhận lịch",
      "content": "Dạ em xác nhận lịch của chị lúc {gio_hen} ngày {ngay_hen} tại {chi_nhanh}. Chị đến sớm 10 phút để em tư vấn da trước nhé ạ."
    },
    {
      "shortcut": "trainghiem",
      "title": "Mời trải nghiệm",
      "content": "Dạ spa đang có buổi trải nghiệm 75 phút giá ưu đãi cho khách mới, có soi da và tư vấn liệu trình miễn phí. Chị muốn đặt lịch ngày nào ạ?"
    },
    {
      "shortcut": "sau",
      "title": "Dặn dò sau dịch vụ",
      "content": "Dạ sau buổi hôm nay chị tránh nắng trực tiếp 48 giờ, chưa trang điểm trong 24 giờ, dùng kem chống nắng mỗi sáng nhé ạ. Có gì bất thường chị nhắn em ngay."
    }
  ],
  "knowledgeDocs": [
    {
      "title": "Quy trình buổi trải nghiệm",
      "content": "Buổi trải nghiệm 75 phút: soi da bằng máy, tư vấn liệu trình, làm sạch sâu, đắp mặt nạ phù hợp loại da. Khách mới được giảm giá buổi trải nghiệm. Không bắt buộc mua gói sau buổi trải nghiệm."
    },
    {
      "title": "Chính sách gói liệu trình",
      "content": "Gói liệu trình dùng trong 6 tháng kể từ buổi đầu. Có thể thanh toán 2 đợt: 50% khi mua, 50% trước buổi thứ 5. Không hoàn tiền buổi chưa dùng nhưng được chuyển nhượng cho người thân một lần."
    },
    {
      "title": "Đặt, dời và hủy lịch",
      "content": "Đặt lịch trước ít nhất 2 giờ. Dời lịch miễn phí nếu báo trước 4 giờ. Không đến mà không báo 2 lần trong một gói thì bị trừ 1 buổi."
    },
    {
      "title": "Lưu ý an toàn",
      "content": "Khách đang mang thai, đang điều trị da liễu hoặc có tiền sử dị ứng mỹ phẩm cần báo kỹ thuật viên trước buổi làm. Trợ lý AI không tư vấn điều trị bệnh da; trường hợp này chuyển cho nhân viên."
    },
    {
      "title": "Giờ mở cửa",
      "content": "Mở cửa 9:00–20:00 mọi ngày trong tuần, nhận khách cuối lúc 19:00."
    }
  ],
  "workflowTemplates": [
    "welcome_new_contact",
    "unanswered_message",
    "thank_after_payment",
    "birthday_greeting",
    "win_back_60_days",
    "complaint_escalation"
  ],
  "reports": [
    "ty_le_den_hen",
    "khach_quay_lai",
    "doanh_thu_theo_ktv",
    "goi_lieu_trinh_ban_ra"
  ]
};
