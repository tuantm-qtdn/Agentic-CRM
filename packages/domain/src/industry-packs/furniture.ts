import type { IndustryPackFile } from './types';

// Nội dung gói "Nội thất – thiết bị" (tài liệu Gói ngành đã chốt 05/12). Dữ liệu mẫu nằm riêng, nạp ở bước sau.
export const furniture: IndustryPackFile = {
  "key": "furniture",
  "businessHours": { "mon": ["08:00", "20:00"], "tue": ["08:00", "20:00"], "wed": ["08:00", "20:00"], "thu": ["08:00", "20:00"], "fri": ["08:00", "20:00"], "sat": ["08:00", "20:00"], "sun": ["08:00", "20:00"] },
  "name": "Nội thất – thiết bị",
  "version": 1,
  "description": "Xưởng, showroom nội thất và thiết bị (bếp, điện máy lắp đặt): khảo sát, báo giá nhiều hạng mục, cọc, sản xuất, lắp đặt, bảo hành.",
  "labels": {
    "deals": "Công trình"
  },
  "ui": {
    "home": "pipeline"
  },
  "pipeline": {
    "name": "Công trình",
    "stages": [
      {
        "name": "Mới",
        "probability": 10,
        "kind": "open",
        "rotDays": 3
      },
      {
        "name": "Khảo sát",
        "probability": 25,
        "kind": "open",
        "rotDays": 7
      },
      {
        "name": "Thiết kế, báo giá",
        "probability": 40,
        "kind": "open",
        "rotDays": 10
      },
      {
        "name": "Đàm phán",
        "probability": 60,
        "kind": "open",
        "rotDays": 14
      },
      {
        "name": "Ký hợp đồng, cọc",
        "probability": 80,
        "kind": "open",
        "rotDays": 21
      },
      {
        "name": "Sản xuất, giao lắp",
        "probability": 90,
        "kind": "open",
        "rotDays": 30
      },
      {
        "name": "Nghiệm thu",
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
      "Giá cao hơn dự kiến",
      "Chọn xưởng khác",
      "Không ưng thiết kế",
      "Hoãn sửa nhà",
      "Thời gian thi công quá lâu",
      "Không liên lạc được",
      "Khác"
    ],
    "lead_disqualified": [
      "Không liên lạc được",
      "Ngoài khu vực thi công",
      "Ngân sách quá thấp",
      "Sai thông tin hoặc spam",
      "Khác"
    ],
    "order_cancelled": [
      "Khách hủy hợp đồng",
      "Sai kích thước, phải làm lại",
      "Khách đổi thiết kế",
      "Khác"
    ]
  },
  "leadSources": [
    {
      "code": "showroom",
      "label": "Khách đến showroom"
    },
    {
      "code": "facebook_ads",
      "label": "Quảng cáo Facebook"
    },
    {
      "code": "architect",
      "label": "Kiến trúc sư giới thiệu"
    },
    {
      "code": "contractor",
      "label": "Nhà thầu giới thiệu"
    }
  ],
  "productCategories": [
    "Tủ bếp",
    "Tủ áo",
    "Sofa và bàn ghế",
    "Thiết bị bếp",
    "Phụ kiện",
    "Dịch vụ"
  ],
  "productKind": "Hàng làm theo kích thước tính theo m dài hoặc m² (unit 'md', 'm²'); hàng có sẵn có tồn kho; dịch vụ khảo sát, lắp đặt không tồn kho. Báo giá nhiều hạng mục và nhiều phiên bản dùng quotes của M5; thu nhiều đợt dùng M6.",
  "customFields": [
    {
      "entity": "deal",
      "key": "dia_chi_cong_trinh",
      "label": "Địa chỉ công trình",
      "type": "text",
      "required": true
    },
    {
      "entity": "deal",
      "key": "loai_cong_trinh",
      "label": "Loại công trình",
      "type": "select",
      "options": [
        "Căn hộ",
        "Nhà phố",
        "Biệt thự",
        "Văn phòng",
        "Nhà hàng, quán"
      ]
    },
    {
      "entity": "deal",
      "key": "dien_tich",
      "label": "Diện tích (m²)",
      "type": "number"
    },
    {
      "entity": "deal",
      "key": "phong_cach",
      "label": "Phong cách",
      "type": "select",
      "options": [
        "Hiện đại",
        "Tối giản",
        "Tân cổ điển",
        "Indochine",
        "Bắc Âu"
      ]
    },
    {
      "entity": "deal",
      "key": "ngay_muon_xong",
      "label": "Muốn hoàn thành trước",
      "type": "date"
    },
    {
      "entity": "order",
      "key": "ngay_lap_dat",
      "label": "Ngày lắp đặt",
      "type": "date"
    },
    {
      "entity": "order",
      "key": "bao_hanh_den",
      "label": "Bảo hành đến",
      "type": "date"
    }
  ],
  "taskTypes": [
    {
      "key": "site_survey",
      "name": "Khảo sát tại nhà",
      "appointment": true,
      "durationMin": 90,
      "outcomes": [
        "Đã khảo sát",
        "Không gặp khách",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        1440,
        120
      ]
    },
    {
      "key": "send_design",
      "name": "Gửi bản vẽ, báo giá",
      "appointment": false,
      "outcomes": [
        "Đã gửi",
        "Khách yêu cầu sửa"
      ],
      "remindBeforeMin": [
        60
      ]
    },
    {
      "key": "installation",
      "name": "Lắp đặt",
      "appointment": true,
      "durationMin": 240,
      "outcomes": [
        "Hoàn thành",
        "Cần quay lại",
        "Dời lịch"
      ],
      "remindBeforeMin": [
        1440
      ]
    },
    {
      "key": "handover",
      "name": "Nghiệm thu, bàn giao",
      "appointment": true,
      "durationMin": 60,
      "outcomes": [
        "Đã nghiệm thu",
        "Còn tồn tại cần sửa"
      ],
      "remindBeforeMin": [
        1440
      ]
    },
    {
      "key": "maintenance",
      "name": "Bảo trì định kỳ",
      "appointment": true,
      "durationMin": 60,
      "outcomes": [
        "Đã bảo trì",
        "Khách hẹn lại"
      ],
      "remindBeforeMin": [
        1440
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
    "Hẹn khảo sát",
    "Sửa thiết kế",
    "Hỏi tiến độ",
    "Bảo hành",
    "Khiếu nại"
  ],
  "cannedResponses": [
    {
      "shortcut": "chao",
      "title": "Chào khách",
      "content": "Dạ em chào {ten_khach}, em là {ten_nhan_vien} bên nội thất ạ. Anh/chị đang làm nội thất cho căn hộ hay nhà phố, diện tích khoảng bao nhiêu ạ?"
    },
    {
      "shortcut": "khaosat",
      "title": "Hẹn khảo sát",
      "content": "Dạ bên em khảo sát và đo đạc miễn phí trong nội thành. Anh/chị cho em xin địa chỉ công trình và khung giờ thuận tiện để kỹ thuật qua đo ạ."
    },
    {
      "shortcut": "baogia",
      "title": "Gửi báo giá",
      "content": "Dạ em gửi anh/chị báo giá chi tiết từng hạng mục, có hiệu lực 15 ngày. Anh/chị cần đổi vật liệu hay kích thước hạng mục nào em làm bản sửa ngay ạ."
    },
    {
      "shortcut": "tiendo",
      "title": "Báo tiến độ",
      "content": "Dạ đơn của anh/chị đang ở bước {buoc}, dự kiến lắp đặt ngày {ngay_lap_dat}. Em sẽ báo trước 1 ngày khi đội lắp qua ạ."
    }
  ],
  "knowledgeDocs": [
    {
      "title": "Quy trình làm nội thất",
      "content": "1) Tư vấn và khảo sát đo đạc miễn phí nội thành. 2) Thiết kế 3D và báo giá trong 5–7 ngày. 3) Ký hợp đồng, cọc 30%. 4) Sản xuất 15–25 ngày, thanh toán 40% trước khi giao. 5) Lắp đặt, nghiệm thu, thanh toán 30% còn lại."
    },
    {
      "title": "Vật liệu",
      "content": "Gỗ công nghiệp MDF chống ẩm phủ Melamine, Acrylic bóng gương, gỗ tự nhiên sồi, óc chó theo yêu cầu. Phụ kiện bản lề, ray giảm chấn nhập khẩu."
    },
    {
      "title": "Bảo hành",
      "content": "Bảo hành kết cấu 5 năm, phụ kiện 2 năm, bảo trì miễn phí lần đầu sau 6 tháng. Không bảo hành hư hỏng do nước ngập hoặc tác động mạnh."
    },
    {
      "title": "Khu vực thi công",
      "content": "Nhận thi công trong TP.HCM và các tỉnh lân cận Bình Dương, Đồng Nai, Long An; tỉnh xa báo giá vận chuyển riêng."
    }
  ],
  "workflowTemplates": [
    "welcome_new_contact",
    "unanswered_message",
    "deal_two_level_approval",
    "thank_after_payment",
    "complaint_escalation"
  ],
  "reports": [
    "bao_gia_dang_mo",
    "ty_le_khao_sat_ra_hop_dong",
    "cong_no_theo_dot",
    "cong_trinh_theo_buoc"
  ],
  "quantityDecimals": {
    "default": 0,
    "byUnit": {
      "md": 2,
      "m²": 2
    },
    "note": "Cấu hình số chữ số thập phân của số lượng theo đơn vị tính (anh Tuấn chốt 05/12). DB lưu numeric(14,3); giao diện, API và báo giá làm tròn theo cấu hình."
  }
};
