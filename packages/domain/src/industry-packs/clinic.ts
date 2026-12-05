import type { IndustryPackFile } from './types';

// Nội dung gói "Phòng khám" (tài liệu Gói ngành đã chốt 05/12). Dữ liệu mẫu nằm riêng, nạp ở bước sau.
export const clinic: IndustryPackFile = {
  "key": "clinic",
  "businessHours": { "mon": ["08:00", "20:00"], "tue": ["08:00", "20:00"], "wed": ["08:00", "20:00"], "thu": ["08:00", "20:00"], "fri": ["08:00", "20:00"], "sat": ["08:00", "20:00"], "sun": ["08:00", "20:00"] },
  "name": "Phòng khám",
  "version": 1,
  "description": "Phòng khám tư (nha khoa, da liễu, đa khoa nhỏ): đặt lịch khám, nhắc lịch, gói điều trị, tái khám. CRM không lưu bệnh án, chẩn đoán (Q4).",
  "labels": {
    "products": "Dịch vụ",
    "deals": "Kế hoạch điều trị",
    "contacts": "Bệnh nhân, khách hàng"
  },
  "ui": {
    "home": "calendar",
    "calendarColumns": "staff"
  },
  "pipeline": {
    "name": "Kế hoạch điều trị",
    "stages": [
      {
        "name": "Hỏi thông tin",
        "probability": 10,
        "kind": "open",
        "rotDays": 3
      },
      {
        "name": "Đặt lịch khám",
        "probability": 30,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Đã khám, tư vấn",
        "probability": 50,
        "kind": "open",
        "rotDays": 14
      },
      {
        "name": "Đồng ý điều trị",
        "probability": 100,
        "kind": "won"
      },
      {
        "name": "Không điều trị",
        "probability": 0,
        "kind": "lost"
      }
    ]
  },
  "salesReasons": {
    "deal_lost": [
      "Chi phí cao",
      "Chọn cơ sở gần nhà hơn",
      "Muốn tham khảo thêm",
      "Sợ đau, chưa sẵn sàng",
      "Không liên lạc được",
      "Khác"
    ],
    "lead_disqualified": [
      "Không liên lạc được",
      "Dịch vụ phòng khám không có",
      "Sai thông tin hoặc spam",
      "Khác"
    ],
    "order_cancelled": [
      "Bệnh nhân hủy lịch",
      "Không đến",
      "Đổi dịch vụ",
      "Khác"
    ]
  },
  "leadSources": [
    {
      "code": "facebook_ads",
      "label": "Quảng cáo Facebook"
    },
    {
      "code": "google_maps",
      "label": "Google Maps"
    },
    {
      "code": "walk_in",
      "label": "Đến trực tiếp"
    }
  ],
  "productCategories": [
    "Khám và tư vấn",
    "Điều trị",
    "Thẩm mỹ răng",
    "Gói điều trị",
    "Sản phẩm chăm sóc"
  ],
  "productKind": "Dịch vụ có thời lượng (durationMin), không tồn kho; gói điều trị có số lần hẹn (sessions), thanh toán nhiều đợt; sản phẩm chăm sóc có tồn kho.",
  "privacy": {
    "note": "Thông tin sức khỏe là dữ liệu cá nhân nhạy cảm (Luật 91/2025/QH15, Nghị định 356/2025). Không có trường chẩn đoán, bệnh án, đơn thuốc. Trường sensitive chỉ vai trò được cấp xem, mỗi lần xem ghi data_access_logs, không gửi vào LLM.",
    "aiRule": "Trợ lý AI không chẩn đoán, không khuyên dùng thuốc; mọi câu hỏi về triệu chứng chuyển nhân viên kèm lời khuyên đến khám hoặc gọi cấp cứu 115 khi khẩn cấp.",
    "sensitiveRoles": ["sales"]
  },
  "customFields": [
    {
      "entity": "contact",
      "key": "ngay_sinh",
      "label": "Ngày sinh",
      "type": "date",
      "required": true
    },
    {
      "entity": "contact",
      "key": "gioi_tinh",
      "label": "Giới tính",
      "type": "select",
      "options": [
        "Nữ",
        "Nam",
        "Khác"
      ]
    },
    {
      "entity": "contact",
      "key": "nguoi_giam_ho",
      "label": "Người giám hộ (bệnh nhân dưới 16 tuổi)",
      "type": "text"
    },
    {
      "entity": "contact",
      "key": "luu_y_y_te",
      "label": "Lưu ý y tế cho lễ tân (dị ứng thuốc tê, đang mang thai…)",
      "type": "text",
      "sensitive": true
    },
    {
      "entity": "contact",
      "key": "bac_si_phu_trach",
      "label": "Bác sĩ phụ trách",
      "type": "text"
    },
    {
      "entity": "deal",
      "key": "so_lan_hen",
      "label": "Số lần hẹn dự kiến",
      "type": "number"
    }
  ],
  "taskTypes": [
    {
      "key": "exam_booking",
      "name": "Lịch khám",
      "appointment": true,
      "durationMin": 30,
      "outcomes": [
        "Bệnh nhân đến",
        "Không đến",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        1440,
        120
      ]
    },
    {
      "key": "treatment_session",
      "name": "Lần điều trị",
      "appointment": true,
      "durationMin": 60,
      "outcomes": [
        "Bệnh nhân đến",
        "Không đến",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        1440,
        120
      ]
    },
    {
      "key": "recheck",
      "name": "Tái khám",
      "appointment": true,
      "durationMin": 20,
      "outcomes": [
        "Bệnh nhân đến",
        "Không đến",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        4320,
        1440
      ]
    },
    {
      "key": "followup_call",
      "name": "Gọi hỏi thăm sau điều trị",
      "appointment": false,
      "outcomes": [
        "Ổn định",
        "Cần hẹn sớm",
        "Không liên lạc được"
      ],
      "remindBeforeMin": [
        60
      ]
    },
    {
      "key": "noshow_call",
      "name": "Gọi bệnh nhân lỡ hẹn",
      "appointment": false,
      "outcomes": [
        "Đã hẹn lại",
        "Hẹn sau",
        "Không liên lạc được"
      ],
      "remindBeforeMin": [
        30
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
    "Đặt lịch",
    "Dời lịch",
    "Hỏi chi phí",
    "Hỏi sau điều trị",
    "Khẩn cấp",
    "Khiếu nại"
  ],
  "cannedResponses": [
    {
      "shortcut": "chao",
      "title": "Chào bệnh nhân",
      "content": "Dạ phòng khám xin chào {ten_khach}, em là {ten_nhan_vien}. Anh/chị cần đặt lịch khám hay hỏi thông tin dịch vụ ạ?"
    },
    {
      "shortcut": "lich",
      "title": "Xác nhận lịch khám",
      "content": "Dạ phòng khám xác nhận lịch của anh/chị lúc {gio_hen} ngày {ngay_hen} với {bac_si}. Anh/chị đến trước 10 phút để làm thủ tục nhé ạ."
    },
    {
      "shortcut": "khancap",
      "title": "Trường hợp khẩn cấp",
      "content": "Dạ nếu anh/chị đang đau dữ dội, sưng lan rộng hoặc khó thở, vui lòng gọi cấp cứu 115 hoặc đến cơ sở y tế gần nhất ngay. Phòng khám sẽ gọi lại cho anh/chị trong ít phút."
    },
    {
      "shortcut": "taikham",
      "title": "Nhắc tái khám",
      "content": "Dạ đã đến lịch tái khám định kỳ 6 tháng của anh/chị. Anh/chị muốn hẹn ngày nào để em xếp lịch bác sĩ ạ?"
    }
  ],
  "knowledgeDocs": [
    {
      "title": "Dịch vụ và giá tham khảo",
      "content": "Khám và tư vấn 100.000đ (miễn phí nếu làm dịch vụ trong ngày). Cạo vôi, đánh bóng 300.000đ. Trám răng 400.000–800.000đ tùy vật liệu. Giá chính xác sau khi bác sĩ khám."
    },
    {
      "title": "Đặt và dời lịch",
      "content": "Đặt lịch trước ít nhất 2 giờ. Dời lịch miễn phí khi báo trước 4 giờ. Lỡ hẹn 2 lần liên tiếp thì cần đặt cọc 200.000đ cho lần hẹn sau."
    },
    {
      "title": "Giờ làm việc",
      "content": "Thứ 2 đến thứ 7: 8:00–20:00. Chủ nhật: 8:00–12:00. Ngoài giờ trợ lý AI nhận đặt lịch, lễ tân xác nhận vào đầu giờ hôm sau."
    },
    {
      "title": "Giới hạn của trợ lý AI",
      "content": "Trợ lý AI chỉ hỗ trợ đặt lịch, báo giá tham khảo, giờ làm việc và hướng dẫn chung. Không chẩn đoán, không tư vấn dùng thuốc. Triệu chứng nặng hướng dẫn gọi 115."
    },
    {
      "title": "Thanh toán gói điều trị",
      "content": "Gói niềng răng, trồng răng chia tối đa 6 đợt theo kế hoạch điều trị; thanh toán chuyển khoản qua mã QR hoặc tại quầy."
    }
  ],
  "workflowTemplates": [
    "welcome_new_contact",
    "unanswered_message",
    "thank_after_payment",
    "birthday_greeting",
    "complaint_escalation"
  ],
  "reports": [
    "ty_le_den_hen",
    "ty_le_tai_kham_dung_hen",
    "lich_theo_bac_si",
    "ke_hoach_dieu_tri_dang_mo"
  ]
};
