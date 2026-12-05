import type { SampleFile } from './types';

// Dữ liệu mẫu ngành furniture (nội dung đã soạn cùng tài liệu Gói ngành). Ngày giờ tương đối theo ngày nạp.
export const furnitureSample: SampleFile = {
  "story": "'Mộc Phát Interior', xưởng và showroom ở TP.HCM, 1 đội khảo sát, 2 đội lắp đặt.",
  "contactCount": 30,
  "branches": [
    {
      "ref": "b1",
      "name": "Showroom Quận 2 cũ",
      "city": "hcm"
    },
    {
      "ref": "b2",
      "name": "Xưởng Bình Chánh",
      "city": "hcm"
    }
  ],
  "users": [
    {
      "ref": "u_mgr",
      "fullName": "Trương Minh Đức",
      "role": "manager",
      "branch": null
    },
    {
      "ref": "u_s1",
      "fullName": "Lương Thị Mai Anh",
      "role": "sales",
      "branch": "b1",
      "note": "Tư vấn showroom"
    },
    {
      "ref": "u_s2",
      "fullName": "Châu Gia Bảo",
      "role": "sales",
      "branch": "b1",
      "note": "Thiết kế, báo giá"
    },
    {
      "ref": "u_kt",
      "fullName": "Phạm Văn Lực",
      "role": "support",
      "branch": "b2",
      "note": "Trưởng đội lắp đặt"
    },
    {
      "ref": "u_acc",
      "fullName": "Nguyễn Thị Kiều",
      "role": "accountant",
      "branch": null
    }
  ],
  "products": [
    {
      "sku": "TB-MDF",
      "name": "Tủ bếp dưới MDF chống ẩm phủ Melamine",
      "category": "Tủ bếp",
      "unit": "md",
      "priceVnd": 3800000,
      "trackStock": false
    },
    {
      "sku": "TB-ACR",
      "name": "Tủ bếp trên Acrylic bóng gương",
      "category": "Tủ bếp",
      "unit": "md",
      "priceVnd": 4500000,
      "trackStock": false
    },
    {
      "sku": "TB-DA",
      "name": "Mặt đá bếp granite",
      "category": "Tủ bếp",
      "unit": "md",
      "priceVnd": 2200000,
      "trackStock": false
    },
    {
      "sku": "TA-CANLUA",
      "name": "Tủ áo cánh lùa MDF",
      "category": "Tủ áo",
      "unit": "m²",
      "priceVnd": 3200000,
      "trackStock": false
    },
    {
      "sku": "TA-SOI",
      "name": "Tủ áo gỗ sồi tự nhiên",
      "category": "Tủ áo",
      "unit": "m²",
      "priceVnd": 5600000,
      "trackStock": false
    },
    {
      "sku": "SF-L",
      "name": "Sofa góc chữ L vải nỉ",
      "category": "Sofa và bàn ghế",
      "unit": "bộ",
      "priceVnd": 18500000,
      "costVnd": 11000000,
      "stock": {
        "b1": 3,
        "b2": 2
      }
    },
    {
      "sku": "BA-6G",
      "name": "Bộ bàn ăn 6 ghế gỗ sồi",
      "category": "Sofa và bàn ghế",
      "unit": "bộ",
      "priceVnd": 14900000,
      "costVnd": 9000000,
      "stock": {
        "b1": 2,
        "b2": 4
      }
    },
    {
      "sku": "TBB-HUT",
      "name": "Máy hút mùi âm tủ 70cm",
      "category": "Thiết bị bếp",
      "unit": "cái",
      "priceVnd": 6900000,
      "costVnd": 4800000,
      "stock": {
        "b1": 5,
        "b2": 8
      }
    },
    {
      "sku": "TBB-TU",
      "name": "Bếp từ đôi nhập khẩu",
      "category": "Thiết bị bếp",
      "unit": "cái",
      "priceVnd": 12500000,
      "costVnd": 8700000,
      "stock": {
        "b1": 4,
        "b2": 6
      }
    },
    {
      "sku": "TBB-RUA",
      "name": "Chậu rửa inox 2 hố kèm vòi",
      "category": "Thiết bị bếp",
      "unit": "bộ",
      "priceVnd": 3900000,
      "costVnd": 2400000,
      "stock": {
        "b1": 6,
        "b2": 10
      }
    },
    {
      "sku": "PK-RAY",
      "name": "Ray ngăn kéo giảm chấn",
      "category": "Phụ kiện",
      "unit": "bộ",
      "priceVnd": 450000,
      "costVnd": 220000,
      "stock": {
        "b1": 40,
        "b2": 120
      }
    },
    {
      "sku": "PK-DEN",
      "name": "Đèn LED thanh gắn tủ",
      "category": "Phụ kiện",
      "unit": "md",
      "priceVnd": 350000,
      "costVnd": 150000,
      "stock": {
        "b1": 50,
        "b2": 200
      }
    },
    {
      "sku": "DV-KS",
      "name": "Khảo sát, đo đạc tại nhà",
      "category": "Dịch vụ",
      "unit": "lần",
      "priceVnd": 0,
      "trackStock": false
    },
    {
      "sku": "DV-LAP",
      "name": "Vận chuyển và lắp đặt nội thành",
      "category": "Dịch vụ",
      "unit": "lần",
      "priceVnd": 1500000,
      "trackStock": false
    },
    {
      "sku": "DV-BT",
      "name": "Bảo trì sau 6 tháng",
      "category": "Dịch vụ",
      "unit": "lần",
      "priceVnd": 0,
      "trackStock": false
    }
  ],
  "contacts": [
    {
      "ref": "c_thao",
      "fullName": "Vũ Phương Thảo",
      "gender": "f",
      "phone": "0100000301",
      "branch": "b1",
      "owner": "u_s1",
      "note": "Căn hộ 75m² mới nhận nhà, làm tủ bếp và tủ áo"
    },
    {
      "ref": "c_binh",
      "fullName": "Lê Quốc Bình",
      "gender": "m",
      "phone": "0100000302",
      "branch": "b1",
      "owner": "u_s2",
      "note": "Nhà phố 4 tầng, đã ký hợp đồng, đang sản xuất"
    },
    {
      "ref": "c_uyen",
      "fullName": "Hồ Khánh Uyên",
      "gender": "f",
      "phone": "0100000303",
      "branch": "b1",
      "owner": "u_s1",
      "note": "Đã nghiệm thu 6 tháng trước, đến hạn bảo trì"
    },
    {
      "ref": "c_ktsnam",
      "fullName": "KTS Trần Hoài Nam",
      "gender": "m",
      "phone": "0100000304",
      "branch": "b1",
      "owner": "u_mgr",
      "note": "Kiến trúc sư cộng tác, hay giới thiệu khách"
    }
  ],
  "leads": [
    {
      "ref": "l1",
      "contact": null,
      "newContact": {
        "fullName": "Mai Thanh Hạnh",
        "phone": "0100000305"
      },
      "source": "architect",
      "referrer": "c_ktsnam",
      "need": "Làm nội thất trọn gói căn hộ 2PN",
      "estimatedValueVnd": 180000000,
      "day": -1,
      "time": "14:20",
      "owner": "u_s1",
      "status": "contacted"
    },
    {
      "ref": "l2",
      "contact": null,
      "newContact": {
        "fullName": "Kiều Văn Tài",
        "phone": "0100000306"
      },
      "source": "facebook_ads",
      "need": "Hỏi giá tủ bếp chữ L 4 mét",
      "estimatedValueVnd": 35000000,
      "day": 0,
      "time": "09:05",
      "owner": null,
      "status": "new"
    }
  ],
  "deals": [
    {
      "ref": "d1",
      "contact": "c_thao",
      "title": "Chị Thảo – tủ bếp và tủ áo căn hộ 75m²",
      "stage": "Thiết kế, báo giá",
      "owner": "u_s2",
      "day": -9,
      "expectedCloseDay": 10,
      "custom": {
        "dia_chi_cong_trinh": "Căn hộ tầng 12, Thủ Đức",
        "loai_cong_trinh": "Căn hộ",
        "dien_tich": 75,
        "phong_cach": "Tối giản"
      }
    },
    {
      "ref": "d2",
      "contact": "c_binh",
      "title": "Anh Bình – nội thất nhà phố 4 tầng",
      "stage": "Sản xuất, giao lắp",
      "owner": "u_s2",
      "day": -40,
      "custom": {
        "dia_chi_cong_trinh": "Nhà phố Quận 7",
        "loai_cong_trinh": "Nhà phố",
        "dien_tich": 220,
        "phong_cach": "Hiện đại"
      }
    }
  ],
  "quotes": [
    {
      "ref": "q1",
      "deal": "d1",
      "contact": "c_thao",
      "version": 1,
      "status": "rejected",
      "day": -6,
      "validDays": 15,
      "rejectNote": "Muốn đổi tủ trên sang MDF cho rẻ hơn",
      "items": [
        {
          "sku": "TB-MDF",
          "quantity": 3
        },
        {
          "sku": "TB-ACR",
          "quantity": 3
        },
        {
          "sku": "TB-DA",
          "quantity": 3
        },
        {
          "sku": "TA-CANLUA",
          "quantity": 7
        },
        {
          "sku": "PK-RAY",
          "quantity": 6
        },
        {
          "sku": "DV-LAP",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "q2",
      "deal": "d1",
      "contact": "c_thao",
      "version": 2,
      "status": "sent",
      "day": -1,
      "validDays": 15,
      "items": [
        {
          "sku": "TB-MDF",
          "quantity": 6
        },
        {
          "sku": "TB-DA",
          "quantity": 3
        },
        {
          "sku": "TA-CANLUA",
          "quantity": 7
        },
        {
          "sku": "PK-RAY",
          "quantity": 6
        },
        {
          "sku": "PK-DEN",
          "quantity": 3
        },
        {
          "sku": "DV-LAP",
          "quantity": 1
        }
      ],
      "note": "Bản sửa lần 2, demo so sánh phiên bản báo giá"
    }
  ],
  "quantityNote": "Hiện order_items.quantity và quote_items.quantity là int, nên mẫu làm tròn theo mét dài, m² nguyên. Nội thất thực tế cần số lẻ (3,2 md): em ghi vào báo cáo đánh giá như một khoảng trống cần quyết định.",
  "orders": [
    {
      "ref": "o1",
      "contact": "c_binh",
      "branch": "b2",
      "deal": "d2",
      "day": -30,
      "status": "confirmed",
      "paid": "partial",
      "paidPct": 30,
      "source": "showroom",
      "items": [
        {
          "sku": "TB-ACR",
          "quantity": 5
        },
        {
          "sku": "TB-DA",
          "quantity": 5
        },
        {
          "sku": "TA-SOI",
          "quantity": 12
        },
        {
          "sku": "TBB-TU",
          "quantity": 1
        },
        {
          "sku": "TBB-HUT",
          "quantity": 1
        },
        {
          "sku": "DV-LAP",
          "quantity": 2
        }
      ],
      "custom": {
        "ngay_lap_dat": {
          "day": 6
        }
      },
      "note": "Đã cọc 30%, đợt 2 (40%) trước khi giao"
    },
    {
      "ref": "o2",
      "contact": "c_uyen",
      "branch": "b1",
      "day": -185,
      "status": "completed",
      "paid": "full",
      "source": "facebook_ads",
      "items": [
        {
          "sku": "TB-MDF",
          "quantity": 4
        },
        {
          "sku": "TB-DA",
          "quantity": 4
        },
        {
          "sku": "TBB-RUA",
          "quantity": 1
        },
        {
          "sku": "DV-LAP",
          "quantity": 1
        }
      ],
      "custom": {
        "bao_hanh_den": {
          "day": 1640
        }
      }
    },
    {
      "ref": "o3",
      "contact": "c_thao",
      "branch": "b1",
      "day": -20,
      "status": "completed",
      "paid": "full",
      "source": "showroom",
      "items": [
        {
          "sku": "BA-6G",
          "quantity": 1
        }
      ]
    }
  ],
  "generatedOrders": {
    "count": 10,
    "daysBack": 180,
    "itemsPerOrder": [
      1,
      4
    ],
    "paidMix": {
      "full": 0.6,
      "partial": 0.35,
      "none": 0.05
    }
  },
  "appointments": [
    {
      "type": "site_survey",
      "contact": null,
      "fromLead": "l1",
      "staff": "u_s1",
      "branch": "b1",
      "day": 1,
      "time": "15:00",
      "status": "confirmed",
      "location": "Căn hộ khách, Bình Thạnh"
    },
    {
      "type": "installation",
      "contact": "c_binh",
      "staff": "u_kt",
      "branch": "b2",
      "day": 6,
      "time": "08:00",
      "status": "confirmed",
      "location": "Nhà phố Quận 7"
    },
    {
      "type": "maintenance",
      "contact": "c_uyen",
      "staff": "u_kt",
      "branch": "b2",
      "day": 3,
      "time": "10:00",
      "status": "pending"
    }
  ],
  "tasks": [
    {
      "type": "send_design",
      "contact": "c_thao",
      "deal": "d1",
      "title": "Chị Thảo phản hồi báo giá v2",
      "owner": "u_s2",
      "day": 1,
      "time": "17:00"
    },
    {
      "type": "call",
      "contact": "c_binh",
      "title": "Nhắc anh Bình thanh toán đợt 2 trước khi giao",
      "owner": "u_acc",
      "day": 2,
      "time": "09:00"
    },
    {
      "type": "call",
      "contact": null,
      "lead": "l2",
      "title": "Gọi anh Tài hỏi kích thước bếp",
      "owner": null,
      "day": 0,
      "time": "11:00"
    }
  ],
  "conversations": [
    {
      "contact": null,
      "newContactFromLead": "l2",
      "channel": "messenger",
      "handledBy": "ai",
      "label": "Hỏi giá",
      "messages": [
        {
          "from": "customer",
          "minAgo": 120,
          "text": "Tủ bếp chữ L dài 4 mét làm MDF hết khoảng bao nhiêu vậy shop"
        },
        {
          "from": "ai",
          "minAgo": 119,
          "text": "Dạ tủ bếp dưới MDF chống ẩm giá 3.800.000đ mỗi mét dài, mặt đá granite 2.200.000đ mỗi mét dài; nếu làm cả tủ trên thì tính thêm theo vật liệu. Bên em khảo sát đo đạc miễn phí để báo giá chính xác, anh cho em xin địa chỉ và khung giờ thuận tiện ạ."
        }
      ],
      "note": "Giá lấy từ danh mục sản phẩm trong DB"
    },
    {
      "contact": "c_binh",
      "channel": "zalo",
      "handledBy": "human",
      "owner": "u_s2",
      "label": "Hỏi tiến độ",
      "messages": [
        {
          "from": "customer",
          "minAgo": 300,
          "text": "Tủ áo gỗ sồi nhà anh làm tới đâu rồi em, tuần sau lắp được không"
        },
        {
          "from": "staff",
          "minAgo": 280,
          "text": "Dạ xưởng đang sơn hoàn thiện, dự kiến lắp sáng thứ 6 tuần sau ạ. Em gửi anh ảnh tiến độ ngay."
        }
      ]
    }
  ]
};
