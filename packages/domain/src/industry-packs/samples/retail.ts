import type { SampleFile } from './types';

// Dữ liệu mẫu ngành retail (nội dung đã soạn cùng tài liệu Gói ngành). Ngày giờ tương đối theo ngày nạp.
export const retailSample: SampleFile = {
  "story": "Shop mỹ phẩm online 'Mộc Lan Cosmetics' bán qua Fanpage, Zalo và 2 cửa hàng.",
  "contactCount": 40,
  "branches": [
    {
      "ref": "b1",
      "name": "Cửa hàng Quận 3",
      "city": "hcm"
    },
    {
      "ref": "b2",
      "name": "Cửa hàng Cầu Giấy",
      "city": "hn"
    }
  ],
  "users": [
    {
      "ref": "u_mgr",
      "fullName": "Lê Thị Hồng",
      "role": "manager",
      "branch": null
    },
    {
      "ref": "u_s1",
      "fullName": "Nguyễn Minh Thư",
      "role": "sales",
      "branch": "b1"
    },
    {
      "ref": "u_s2",
      "fullName": "Phạm Quốc Bảo",
      "role": "sales",
      "branch": "b2"
    },
    {
      "ref": "u_cs",
      "fullName": "Trần Ngọc Hân",
      "role": "support",
      "branch": "b1"
    },
    {
      "ref": "u_acc",
      "fullName": "Đỗ Thanh Tâm",
      "role": "accountant",
      "branch": null
    }
  ],
  "products": [
    {
      "sku": "SRM-01",
      "name": "Sữa rửa mặt dịu nhẹ 150ml",
      "category": "Chăm sóc da",
      "unit": "chai",
      "priceVnd": 189000,
      "costVnd": 95000,
      "stock": {
        "b1": 60,
        "b2": 60
      }
    },
    {
      "sku": "KCN-02",
      "name": "Kem chống nắng SPF50 50ml",
      "category": "Chăm sóc da",
      "unit": "tuýp",
      "priceVnd": 265000,
      "costVnd": 140000,
      "stock": {
        "b1": 40,
        "b2": 40
      }
    },
    {
      "sku": "TONER-03",
      "name": "Nước hoa hồng 200ml",
      "category": "Chăm sóc da",
      "unit": "chai",
      "priceVnd": 159000,
      "costVnd": 70000,
      "stock": {
        "b1": 0,
        "b2": 0
      }
    },
    {
      "sku": "SERUM-04",
      "name": "Serum vitamin C 30ml",
      "category": "Chăm sóc da",
      "unit": "chai",
      "priceVnd": 420000,
      "costVnd": 210000,
      "stock": {
        "b1": 25,
        "b2": 3
      }
    },
    {
      "sku": "MASK-05",
      "name": "Mặt nạ đất sét 100g",
      "category": "Chăm sóc da",
      "unit": "hũ",
      "priceVnd": 210000,
      "costVnd": 90000,
      "stock": {
        "b1": 30,
        "b2": 30
      }
    },
    {
      "sku": "SON-06",
      "name": "Son lì màu đỏ gạch",
      "category": "Trang điểm",
      "unit": "thỏi",
      "priceVnd": 245000,
      "costVnd": 110000,
      "stock": {
        "b1": 50,
        "b2": 20
      }
    },
    {
      "sku": "CUSHION-07",
      "name": "Phấn nước che khuyết điểm",
      "category": "Trang điểm",
      "unit": "hộp",
      "priceVnd": 390000,
      "costVnd": 180000,
      "stock": {
        "b1": 18,
        "b2": 12
      }
    },
    {
      "sku": "MASCARA-08",
      "name": "Mascara chống trôi",
      "category": "Trang điểm",
      "unit": "cây",
      "priceVnd": 199000,
      "costVnd": 85000,
      "stock": {
        "b1": 35,
        "b2": 35
      }
    },
    {
      "sku": "DG-09",
      "name": "Dầu gội thảo dược 400ml",
      "category": "Chăm sóc tóc",
      "unit": "chai",
      "priceVnd": 175000,
      "costVnd": 80000,
      "stock": {
        "b1": 45,
        "b2": 45
      }
    },
    {
      "sku": "DX-10",
      "name": "Dầu xả phục hồi 400ml",
      "category": "Chăm sóc tóc",
      "unit": "chai",
      "priceVnd": 175000,
      "costVnd": 80000,
      "stock": {
        "b1": 45,
        "b2": 40
      }
    },
    {
      "sku": "UOT-11",
      "name": "Tinh dầu dưỡng tóc 50ml",
      "category": "Chăm sóc tóc",
      "unit": "chai",
      "priceVnd": 230000,
      "costVnd": 100000,
      "stock": {
        "b1": 20,
        "b2": 20
      }
    },
    {
      "sku": "BONG-12",
      "name": "Bông tẩy trang 120 miếng",
      "category": "Phụ kiện",
      "unit": "gói",
      "priceVnd": 45000,
      "costVnd": 18000,
      "stock": {
        "b1": 150,
        "b2": 150
      }
    },
    {
      "sku": "COMBO-13",
      "name": "Combo sạch da (sữa rửa mặt + nước hoa hồng)",
      "category": "Chăm sóc da",
      "unit": "bộ",
      "priceVnd": 319000,
      "costVnd": 165000,
      "trackStock": false
    },
    {
      "sku": "TUI-14",
      "name": "Túi đựng mỹ phẩm",
      "category": "Phụ kiện",
      "unit": "cái",
      "priceVnd": 89000,
      "costVnd": 30000,
      "stock": {
        "b1": 70,
        "b2": 70
      }
    },
    {
      "sku": "GUONG-15",
      "name": "Gương trang điểm gấp gọn",
      "category": "Phụ kiện",
      "unit": "cái",
      "priceVnd": 120000,
      "costVnd": 50000,
      "stock": {
        "b1": 15,
        "b2": 0
      }
    }
  ],
  "contacts": [
    {
      "ref": "c_lan",
      "fullName": "Nguyễn Thị Lan",
      "gender": "f",
      "phone": "0100000001",
      "branch": "b1",
      "owner": "u_s1",
      "custom": {
        "kenh_ua_thich": "Zalo"
      },
      "note": "Khách quen, đã mua 6 đơn, sắp lên hạng Vàng"
    },
    {
      "ref": "c_minh",
      "fullName": "Trần Văn Minh",
      "gender": "m",
      "phone": "0100000002",
      "email": "minh@example.vn",
      "branch": "b2",
      "owner": "u_s2",
      "note": "Mua quà cho vợ, hỏi kỹ về hàng chính hãng"
    },
    {
      "ref": "c_vy",
      "fullName": "Phạm Ngọc Vy",
      "gender": "f",
      "phone": "0100000003",
      "branch": "b1",
      "owner": null,
      "note": "Khách mới từ Fanpage, đang hỏi serum vitamin C"
    },
    {
      "ref": "c_huong",
      "fullName": "Lê Thu Hương",
      "gender": "f",
      "phone": "0100000004",
      "branch": "b2",
      "owner": "u_s2",
      "note": "Có đơn đã giao nhưng phàn nàn giao chậm"
    },
    {
      "ref": "c_trang",
      "fullName": "Võ Thanh Trang",
      "gender": "f",
      "phone": "0100000005",
      "branch": "b1",
      "owner": "u_s1",
      "note": "Lâu không mua, đơn cuối 70 ngày trước"
    }
  ],
  "leads": [
    {
      "ref": "l1",
      "contact": "c_vy",
      "source": "messenger",
      "need": "Hỏi serum vitamin C cho da dầu mụn",
      "estimatedValueVnd": 420000,
      "day": 0,
      "time": "09:15",
      "owner": null,
      "status": "new"
    },
    {
      "ref": "l2",
      "contact": null,
      "newContact": {
        "fullName": "Đặng Khánh Linh",
        "phone": "0100000006"
      },
      "source": "web_form",
      "need": "Muốn mua combo quà tặng 20 bộ cho công ty",
      "estimatedValueVnd": 6380000,
      "day": -2,
      "time": "15:40",
      "owner": "u_s1",
      "status": "contacted",
      "firstContactOverdue": false
    },
    {
      "ref": "l3",
      "contact": null,
      "newContact": {
        "fullName": "Bùi Gia Huy",
        "phone": "0100000007"
      },
      "source": "zalo",
      "need": "Hỏi giá son lì, chưa trả lời",
      "estimatedValueVnd": 245000,
      "day": -1,
      "time": "20:10",
      "owner": "u_s2",
      "status": "new",
      "firstContactOverdue": true
    }
  ],
  "deals": [
    {
      "ref": "d1",
      "contact": null,
      "fromLead": "l2",
      "title": "20 bộ quà tặng cuối năm",
      "stage": "Đã báo giá",
      "amountVnd": 6380000,
      "owner": "u_s1",
      "day": -1,
      "expectedCloseDay": 5,
      "items": [
        {
          "sku": "COMBO-13",
          "quantity": 20,
          "discountPct": 0
        }
      ]
    }
  ],
  "orders": [
    {
      "ref": "o1",
      "contact": "c_lan",
      "branch": "b1",
      "day": -40,
      "status": "completed",
      "paid": "full",
      "source": "zalo",
      "items": [
        {
          "sku": "KCN-02",
          "quantity": 2
        },
        {
          "sku": "SRM-01",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "o2",
      "contact": "c_lan",
      "branch": "b1",
      "day": -12,
      "status": "completed",
      "paid": "full",
      "source": "zalo",
      "items": [
        {
          "sku": "SERUM-04",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "o3",
      "contact": "c_minh",
      "branch": "b2",
      "day": -3,
      "status": "shipped",
      "paid": "cod",
      "source": "messenger",
      "items": [
        {
          "sku": "CUSHION-07",
          "quantity": 1
        },
        {
          "sku": "SON-06",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "o4",
      "contact": "c_huong",
      "branch": "b2",
      "day": -8,
      "status": "completed",
      "paid": "full",
      "source": "store",
      "items": [
        {
          "sku": "DG-09",
          "quantity": 1
        },
        {
          "sku": "DX-10",
          "quantity": 1
        }
      ]
    },
    {
      "ref": "o5",
      "contact": "c_vy",
      "branch": "b1",
      "day": 0,
      "status": "confirmed",
      "paid": "none",
      "paymentRequest": "vietqr",
      "source": "messenger",
      "items": [
        {
          "sku": "SERUM-04",
          "quantity": 1
        },
        {
          "sku": "BONG-12",
          "quantity": 2
        }
      ],
      "note": "Đơn đang chờ chuyển khoản, dùng để demo QR"
    },
    {
      "ref": "o6",
      "contact": "c_trang",
      "branch": "b1",
      "day": -70,
      "status": "completed",
      "paid": "full",
      "source": "store",
      "items": [
        {
          "sku": "MASK-05",
          "quantity": 2
        }
      ]
    },
    {
      "ref": "o7",
      "contact": "c_minh",
      "branch": "b2",
      "day": -25,
      "status": "cancelled",
      "cancelReason": "Khách đổi ý",
      "paid": "none",
      "source": "messenger",
      "items": [
        {
          "sku": "GUONG-15",
          "quantity": 1
        }
      ]
    }
  ],
  "generatedOrders": {
    "count": 13,
    "daysBack": 90,
    "itemsPerOrder": [
      1,
      3
    ],
    "paidMix": {
      "full": 0.75,
      "partial": 0.1,
      "none": 0.15
    }
  },
  "tasks": [
    {
      "type": "aftercare",
      "contact": "c_minh",
      "title": "Hỏi thăm anh Minh sau khi nhận hàng",
      "owner": "u_cs",
      "day": 1,
      "time": "10:00"
    },
    {
      "type": "call",
      "contact": "c_trang",
      "title": "Gọi lại chị Trang, lâu không mua",
      "owner": "u_s1",
      "day": -1,
      "time": "14:00",
      "overdue": true
    },
    {
      "type": "send_quote",
      "contact": null,
      "deal": "d1",
      "title": "Gửi báo giá bản cập nhật cho chị Linh",
      "owner": "u_s1",
      "day": 0,
      "time": "16:00"
    },
    {
      "type": "call",
      "contact": "c_huong",
      "title": "Xin lỗi chị Hương vì giao chậm, tặng voucher",
      "owner": "u_cs",
      "day": 0,
      "time": "11:00"
    }
  ],
  "conversations": [
    {
      "contact": "c_vy",
      "channel": "messenger",
      "handledBy": "ai",
      "label": "Hỏi giá",
      "messages": [
        {
          "from": "customer",
          "minAgo": 50,
          "text": "Shop ơi serum vitamin C còn hàng không ạ? Da em dầu mụn dùng được không?"
        },
        {
          "from": "ai",
          "minAgo": 49,
          "text": "Dạ chào chị, serum vitamin C 30ml giá 420.000đ, cửa hàng Quận 3 còn 25 chai ạ. Sản phẩm dạng lỏng nhẹ, da dầu dùng được; da đang mụn viêm chị nên dùng buổi tối và test trước ở vùng nhỏ ạ."
        },
        {
          "from": "customer",
          "minAgo": 30,
          "text": "Em lấy 1 chai với 2 gói bông tẩy trang nha, giao về Quận 3"
        },
        {
          "from": "ai",
          "minAgo": 29,
          "text": "Dạ em đã tạo đơn gồm 1 serum và 2 gói bông tẩy trang, tổng 510.000đ, miễn phí giao hàng. Chị quét mã QR trong đơn để chuyển khoản giúp em ạ."
        }
      ]
    },
    {
      "contact": "c_huong",
      "channel": "zalo",
      "handledBy": "human",
      "owner": "u_cs",
      "label": "Khiếu nại",
      "handoffReason": "Khách phàn nàn",
      "handoffSummary": "Chị Hương nhận hàng trễ 3 ngày, không hài lòng, muốn được bồi thường.",
      "messages": [
        {
          "from": "customer",
          "minAgo": 180,
          "text": "Đơn của chị giao trễ 3 ngày mà không ai báo, chị rất không hài lòng"
        },
        {
          "from": "ai",
          "minAgo": 179,
          "text": "Dạ em rất xin lỗi chị. Em đã chuyển cho chị Hân bên chăm sóc khách hàng xử lý ngay cho chị ạ."
        },
        {
          "from": "staff",
          "minAgo": 120,
          "text": "Dạ em Hân đây ạ, em xin lỗi chị vì giao chậm. Shop gửi chị voucher 50.000đ cho đơn sau và em sẽ gọi chị trong sáng nay ạ."
        }
      ]
    },
    {
      "contact": null,
      "newContactFromLead": "l3",
      "channel": "zalo",
      "handledBy": "staff_pending",
      "label": "Hỏi giá",
      "messages": [
        {
          "from": "customer",
          "minAgo": 900,
          "text": "Son lì đỏ gạch giá bao nhiêu shop"
        }
      ],
      "note": "Chưa ai trả lời, quá SLA để demo nhắc"
    }
  ]
};
