import type { SampleFile } from './types';

// Dữ liệu mẫu ngành spa (nội dung đã soạn cùng tài liệu Gói ngành). Ngày giờ tương đối theo ngày nạp.
export const spaSample: SampleFile = {
  "story": "'Hoa Sen Spa', 2 chi nhánh ở TP.HCM, 6 kỹ thuật viên, khách chủ yếu nhắn Zalo.",
  "contactCount": 40,
  "branches": [
    {
      "ref": "b1",
      "name": "Hoa Sen Spa Phú Nhuận",
      "city": "hcm"
    },
    {
      "ref": "b2",
      "name": "Hoa Sen Spa Quận 7",
      "city": "hcm"
    }
  ],
  "users": [
    {
      "ref": "u_mgr",
      "fullName": "Nguyễn Thị Kim Oanh",
      "role": "manager",
      "branch": null
    },
    {
      "ref": "u_lt1",
      "fullName": "Trần Mỹ Duyên",
      "role": "support",
      "branch": "b1",
      "note": "Lễ tân"
    },
    {
      "ref": "u_ktv1",
      "fullName": "Lê Thị Thu",
      "role": "sales",
      "branch": "b1",
      "note": "Kỹ thuật viên"
    },
    {
      "ref": "u_ktv2",
      "fullName": "Phạm Ngọc Hà",
      "role": "sales",
      "branch": "b1",
      "note": "Kỹ thuật viên"
    },
    {
      "ref": "u_ktv3",
      "fullName": "Võ Thanh Nhàn",
      "role": "sales",
      "branch": "b2",
      "note": "Kỹ thuật viên"
    },
    {
      "ref": "u_ktv4",
      "fullName": "Huỳnh Bảo Ngọc",
      "role": "sales",
      "branch": "b2",
      "note": "Kỹ thuật viên"
    }
  ],
  "products": [
    {
      "sku": "DV-LAMSACH",
      "name": "Chăm sóc da cơ bản 60 phút",
      "category": "Chăm sóc da mặt",
      "unit": "lần",
      "priceVnd": 350000,
      "trackStock": false,
      "durationMin": 60
    },
    {
      "sku": "DV-TRAINGHIEM",
      "name": "Buổi trải nghiệm soi da và chăm sóc 75 phút",
      "category": "Chăm sóc da mặt",
      "unit": "lần",
      "priceVnd": 199000,
      "trackStock": false,
      "durationMin": 75
    },
    {
      "sku": "DV-MUN",
      "name": "Trị liệu mụn chuyên sâu 90 phút",
      "category": "Trị liệu",
      "unit": "lần",
      "priceVnd": 650000,
      "trackStock": false,
      "durationMin": 90
    },
    {
      "sku": "DV-NAM",
      "name": "Trị liệu nám bằng ánh sáng 60 phút",
      "category": "Trị liệu",
      "unit": "lần",
      "priceVnd": 900000,
      "trackStock": false,
      "durationMin": 60
    },
    {
      "sku": "DV-CANGBONG",
      "name": "Nâng cơ, căng bóng da 75 phút",
      "category": "Trị liệu",
      "unit": "lần",
      "priceVnd": 1200000,
      "trackStock": false,
      "durationMin": 75
    },
    {
      "sku": "DV-MASSAGE",
      "name": "Massage body thư giãn 90 phút",
      "category": "Body và thư giãn",
      "unit": "lần",
      "priceVnd": 450000,
      "trackStock": false,
      "durationMin": 90
    },
    {
      "sku": "DV-GOIDAU",
      "name": "Gội đầu dưỡng sinh 45 phút",
      "category": "Body và thư giãn",
      "unit": "lần",
      "priceVnd": 150000,
      "trackStock": false,
      "durationMin": 45
    },
    {
      "sku": "GOI-MUN10",
      "name": "Gói trị mụn 10 buổi",
      "category": "Gói liệu trình",
      "unit": "gói",
      "priceVnd": 5200000,
      "trackStock": false,
      "sessions": 10,
      "serviceSku": "DV-MUN"
    },
    {
      "sku": "GOI-NAM8",
      "name": "Gói trị nám 8 buổi",
      "category": "Gói liệu trình",
      "unit": "gói",
      "priceVnd": 6400000,
      "trackStock": false,
      "sessions": 8,
      "serviceSku": "DV-NAM"
    },
    {
      "sku": "GOI-CB10",
      "name": "Gói chăm sóc da cơ bản 10 buổi",
      "category": "Gói liệu trình",
      "unit": "gói",
      "priceVnd": 2800000,
      "trackStock": false,
      "sessions": 10,
      "serviceSku": "DV-LAMSACH"
    },
    {
      "sku": "MP-KCN",
      "name": "Kem chống nắng phổ rộng 50ml",
      "category": "Mỹ phẩm bán lẻ",
      "unit": "tuýp",
      "priceVnd": 380000,
      "costVnd": 190000,
      "stock": {
        "b1": 20,
        "b2": 15
      }
    },
    {
      "sku": "MP-SERUM",
      "name": "Serum phục hồi B5 30ml",
      "category": "Mỹ phẩm bán lẻ",
      "unit": "chai",
      "priceVnd": 450000,
      "costVnd": 220000,
      "stock": {
        "b1": 12,
        "b2": 2
      }
    },
    {
      "sku": "MP-SRM",
      "name": "Sữa rửa mặt cho da mụn 120ml",
      "category": "Mỹ phẩm bán lẻ",
      "unit": "chai",
      "priceVnd": 290000,
      "costVnd": 130000,
      "stock": {
        "b1": 25,
        "b2": 25
      }
    }
  ],
  "contacts": [
    {
      "ref": "c_ngan",
      "fullName": "Phạm Thu Ngân",
      "gender": "f",
      "phone": "0100000101",
      "branch": "b1",
      "owner": "u_ktv1",
      "custom": {
        "loai_da": "Da dầu",
        "van_de_da": [
          "Mụn",
          "Thâm"
        ],
        "ktv_ua_thich": "Lê Thị Thu"
      },
      "note": "Đang dùng gói trị mụn 10 buổi, đã làm 4 buổi"
    },
    {
      "ref": "c_quynh",
      "fullName": "Đỗ Ngọc Quỳnh",
      "gender": "f",
      "phone": "0100000102",
      "branch": "b1",
      "owner": null,
      "custom": {
        "loai_da": "Da hỗn hợp",
        "van_de_da": [
          "Mụn"
        ]
      },
      "note": "Khách mới nhắn Zalo hỏi gói trị mụn"
    },
    {
      "ref": "c_yen",
      "fullName": "Nguyễn Hải Yến",
      "gender": "f",
      "phone": "0100000103",
      "branch": "b2",
      "owner": "u_ktv3",
      "custom": {
        "loai_da": "Da khô",
        "van_de_da": [
          "Nám, tàn nhang",
          "Lão hóa"
        ],
        "di_ung": "Dị ứng retinol nồng độ cao"
      },
      "note": "Đã trải nghiệm, đang cân nhắc gói trị nám"
    },
    {
      "ref": "c_tam",
      "fullName": "Lý Minh Tâm",
      "gender": "f",
      "phone": "0100000104",
      "branch": "b2",
      "owner": "u_ktv4",
      "note": "Hay hủy lịch sát giờ"
    },
    {
      "ref": "c_khoa",
      "fullName": "Trịnh Đức Khoa",
      "gender": "m",
      "phone": "0100000105",
      "branch": "b1",
      "owner": "u_ktv2",
      "note": "Khách nam, massage body hàng tháng"
    }
  ],
  "leads": [
    {
      "ref": "l1",
      "contact": "c_quynh",
      "source": "zalo",
      "need": "Hỏi giá gói trị mụn 10 buổi",
      "estimatedValueVnd": 5200000,
      "day": 0,
      "time": "10:20",
      "owner": null,
      "status": "new"
    },
    {
      "ref": "l2",
      "contact": null,
      "newContact": {
        "fullName": "Mai Phương Thảo",
        "phone": "0100000106"
      },
      "source": "facebook_ads",
      "need": "Đăng ký buổi trải nghiệm soi da",
      "estimatedValueVnd": 199000,
      "day": -1,
      "time": "21:05",
      "owner": "u_lt1",
      "status": "new",
      "firstContactOverdue": true
    }
  ],
  "deals": [
    {
      "ref": "d1",
      "contact": "c_yen",
      "title": "Gói trị nám 8 buổi – chị Yến",
      "stage": "Đã trải nghiệm",
      "amountVnd": 6400000,
      "owner": "u_ktv3",
      "day": -5,
      "expectedCloseDay": 3,
      "items": [
        {
          "sku": "GOI-NAM8",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "d2",
      "contact": "c_quynh",
      "fromLead": "l1",
      "title": "Gói trị mụn – chị Quỳnh",
      "stage": "Hỏi giá",
      "amountVnd": 5200000,
      "owner": null,
      "day": 0,
      "items": [
        {
          "sku": "GOI-MUN10",
          "quantity": 1
        }
      ]
    }
  ],
  "orders": [
    {
      "ref": "o1",
      "contact": "c_ngan",
      "branch": "b1",
      "day": -30,
      "status": "completed",
      "paid": "partial",
      "paidPct": 50,
      "source": "store",
      "items": [
        {
          "sku": "GOI-MUN10",
          "quantity": 1
        }
      ],
      "note": "Trả đợt 1: 50%. Đợt 2 trước buổi thứ 5, demo nhắc công nợ"
    },
    {
      "ref": "o2",
      "contact": "c_ngan",
      "branch": "b1",
      "day": -30,
      "status": "completed",
      "paid": "full",
      "source": "store",
      "items": [
        {
          "sku": "MP-SRM",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "o3",
      "contact": "c_khoa",
      "branch": "b1",
      "day": -14,
      "status": "completed",
      "paid": "full",
      "source": "store",
      "items": [
        {
          "sku": "DV-MASSAGE",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "o4",
      "contact": "c_yen",
      "branch": "b2",
      "day": -5,
      "status": "completed",
      "paid": "full",
      "source": "zalo",
      "items": [
        {
          "sku": "DV-TRAINGHIEM",
          "quantity": 1
        }
      ]
    }
  ],
  "generatedOrders": {
    "count": 16,
    "daysBack": 90,
    "itemsPerOrder": [
      1,
      2
    ],
    "paidMix": {
      "full": 0.85,
      "partial": 0.1,
      "none": 0.05
    }
  },
  "appointments": [
    {
      "type": "course_session",
      "contact": "c_ngan",
      "staff": "u_ktv1",
      "branch": "b1",
      "day": 0,
      "time": "14:00",
      "services": [
        "DV-MUN"
      ],
      "status": "confirmed",
      "note": "Buổi thứ 5, cần thu đợt 2 trước khi làm"
    },
    {
      "type": "service_booking",
      "contact": "c_khoa",
      "staff": "u_ktv2",
      "branch": "b1",
      "day": 0,
      "time": "17:30",
      "services": [
        "DV-MASSAGE"
      ],
      "status": "confirmed"
    },
    {
      "type": "trial_booking",
      "contact": null,
      "fromLead": "l2",
      "staff": "u_ktv2",
      "branch": "b1",
      "day": 1,
      "time": "10:00",
      "services": [
        "DV-TRAINGHIEM"
      ],
      "status": "pending"
    },
    {
      "type": "service_booking",
      "contact": "c_tam",
      "staff": "u_ktv4",
      "branch": "b2",
      "day": -2,
      "time": "15:00",
      "services": [
        "DV-LAMSACH"
      ],
      "status": "no_show"
    },
    {
      "type": "service_booking",
      "contact": "c_yen",
      "staff": "u_ktv3",
      "branch": "b2",
      "day": 2,
      "time": "11:00",
      "services": [
        "DV-NAM"
      ],
      "status": "pending"
    }
  ],
  "generatedAppointments": {
    "count": 14,
    "daysRange": [
      -7,
      7
    ],
    "perStaffPerDayMax": 4,
    "workHours": [
      "09:00",
      "19:00"
    ],
    "noShowShare": 0.1
  },
  "tasks": [
    {
      "type": "aftercare_call",
      "contact": "c_yen",
      "title": "Hỏi thăm da chị Yến sau buổi trải nghiệm",
      "owner": "u_ktv3",
      "day": -3,
      "time": "10:00",
      "done": true,
      "outcome": "Da ổn"
    },
    {
      "type": "next_session_reminder",
      "contact": "c_tam",
      "title": "Gọi chị Tâm đặt lại lịch đã lỡ",
      "owner": "u_lt1",
      "day": -1,
      "time": "10:00",
      "overdue": true
    },
    {
      "type": "call",
      "contact": "c_yen",
      "deal": "d1",
      "title": "Chốt gói trị nám với chị Yến",
      "owner": "u_ktv3",
      "day": 1,
      "time": "16:00"
    }
  ],
  "conversations": [
    {
      "contact": "c_quynh",
      "channel": "zalo",
      "handledBy": "ai",
      "label": "Báo giá liệu trình",
      "messages": [
        {
          "from": "customer",
          "minAgo": 40,
          "text": "Spa ơi gói trị mụn bao nhiêu tiền vậy, em bị mụn ẩn với mụn viêm ở cằm"
        },
        {
          "from": "ai",
          "minAgo": 39,
          "text": "Dạ chào chị, gói trị mụn 10 buổi giá 5.200.000đ, mỗi buổi 90 phút, chia thanh toán được 2 đợt ạ. Với mụn viêm em khuyên chị đến buổi trải nghiệm 199.000đ để kỹ thuật viên soi da trước, rồi mới chọn liệu trình ạ."
        },
        {
          "from": "customer",
          "minAgo": 20,
          "text": "Vậy em đặt trải nghiệm sáng thứ 7 được không"
        }
      ],
      "note": "AI sẽ gợi ý khung giờ trống của kỹ thuật viên chi nhánh Phú Nhuận"
    },
    {
      "contact": "c_yen",
      "channel": "zalo",
      "handledBy": "human",
      "owner": "u_ktv3",
      "label": "Phản ứng sau dịch vụ",
      "handoffReason": "Hỏi về phản ứng da",
      "handoffSummary": "Chị Yến hơi đỏ da sau buổi trải nghiệm, có tiền sử dị ứng retinol, cần kỹ thuật viên tư vấn.",
      "messages": [
        {
          "from": "customer",
          "minAgo": 4400,
          "text": "Hôm qua làm xong về da chị hơi đỏ, có sao không em"
        },
        {
          "from": "ai",
          "minAgo": 4399,
          "text": "Dạ em chuyển chị Nhàn, kỹ thuật viên đã làm cho chị, tư vấn ngay cho mình ạ."
        },
        {
          "from": "staff",
          "minAgo": 4380,
          "text": "Dạ chị ơi đỏ nhẹ trong 24 giờ là bình thường, chị đắp khăn mát và chưa dùng kem có retinol nhé. Mai em gọi hỏi thăm chị ạ."
        }
      ]
    }
  ]
};
