import type { SampleFile } from './types';

// Dữ liệu mẫu ngành real_estate (nội dung đã soạn cùng tài liệu Gói ngành). Ngày giờ tương đối theo ngày nạp.
export const realEstateSample: SampleFile = {
  "story": "Sàn 'An Cư Land' 12 sale ở 2 văn phòng, phân phối 2 dự án căn hộ giả lập.",
  "contactCount": 40,
  "branches": [
    {
      "ref": "b1",
      "name": "Văn phòng Thủ Đức",
      "city": "hcm"
    },
    {
      "ref": "b2",
      "name": "Văn phòng Quận 7",
      "city": "hcm"
    }
  ],
  "users": [
    {
      "ref": "u_mgr",
      "fullName": "Hoàng Quốc Việt",
      "role": "manager",
      "branch": null
    },
    {
      "ref": "u_s1",
      "fullName": "Nguyễn Thành Long",
      "role": "sales",
      "branch": "b1"
    },
    {
      "ref": "u_s2",
      "fullName": "Trần Bảo Châu",
      "role": "sales",
      "branch": "b1"
    },
    {
      "ref": "u_s3",
      "fullName": "Lê Hữu Phúc",
      "role": "sales",
      "branch": "b2"
    },
    {
      "ref": "u_s4",
      "fullName": "Phan Thị Diệp",
      "role": "sales",
      "branch": "b2"
    },
    {
      "ref": "u_acc",
      "fullName": "Vũ Thanh Hằng",
      "role": "accountant",
      "branch": null
    }
  ],
  "productsGenerator": {
    "note": "Sinh giỏ hàng: mỗi dự án 2 block x 6 tầng mẫu x 4 căn = 48 căn; tổng 96 căn. Giá = đơn giá m² x diện tích x hệ số tầng (tầng cao +0,5%/tầng) x hệ số hướng.",
    "projects": [
      {
        "category": "Dự án Sky Garden",
        "code": "SG",
        "blocks": [
          "A",
          "B"
        ],
        "floors": [
          5,
          8,
          12,
          15,
          18,
          21
        ],
        "unitsPerFloor": [
          {
            "no": "01",
            "type": "1PN",
            "areaM2": 50,
            "direction": "Đông Nam"
          },
          {
            "no": "02",
            "type": "2PN",
            "areaM2": 68,
            "direction": "Đông Bắc"
          },
          {
            "no": "03",
            "type": "2PN",
            "areaM2": 75,
            "direction": "Tây Nam"
          },
          {
            "no": "04",
            "type": "3PN",
            "areaM2": 95,
            "direction": "Đông Nam"
          }
        ],
        "pricePerM2Vnd": 52000000
      },
      {
        "category": "Dự án Riverside Park",
        "code": "RP",
        "blocks": [
          "R1",
          "R2"
        ],
        "floors": [
          3,
          6,
          9,
          12,
          15,
          18
        ],
        "unitsPerFloor": [
          {
            "no": "01",
            "type": "2PN",
            "areaM2": 70,
            "direction": "Hướng sông"
          },
          {
            "no": "02",
            "type": "2PN",
            "areaM2": 72,
            "direction": "Nội khu"
          },
          {
            "no": "03",
            "type": "3PN",
            "areaM2": 98,
            "direction": "Hướng sông"
          },
          {
            "no": "04",
            "type": "1PN",
            "areaM2": 48,
            "direction": "Nội khu"
          }
        ],
        "pricePerM2Vnd": 61000000
      }
    ],
    "directionFactor": {
      "Đông Nam": 1.03,
      "Hướng sông": 1.05,
      "Đông Bắc": 1.0,
      "Tây Nam": 0.98,
      "Nội khu": 0.97
    },
    "skuPattern": "{code}-{block}-{floor2}{no}",
    "skuNote": "floor2 = số tầng 2 chữ số (09, 12)",
    "namePattern": "Căn {block}-{floor}{no} · {type} · {areaM2}m² · {direction}",
    "statusMix": {
      "available": 0.7,
      "held": 0.05,
      "deposited": 0.1,
      "sold": 0.15
    }
  },
  "contacts": [
    {
      "ref": "c_dung",
      "fullName": "Phạm Văn Dũng",
      "gender": "m",
      "phone": "0100000201",
      "branch": "b1",
      "owner": "u_s1",
      "note": "Mua để ở, gia đình 4 người, cần 3PN, vay 50%"
    },
    {
      "ref": "c_ha",
      "fullName": "Ngô Thị Thu Hà",
      "gender": "f",
      "phone": "0100000202",
      "branch": "b2",
      "owner": "u_s3",
      "note": "Nhà đầu tư, đã mua 1 căn Riverside, hỏi thêm căn cho thuê"
    },
    {
      "ref": "c_son",
      "fullName": "Đinh Công Sơn",
      "gender": "m",
      "phone": "0100000203",
      "branch": "b1",
      "owner": "u_s2",
      "note": "Đang giữ chỗ 1 căn, hạn giữ còn 6 giờ"
    },
    {
      "ref": "c_kien",
      "fullName": "Tạ Trung Kiên",
      "gender": "m",
      "phone": "0100000204",
      "branch": "b1",
      "owner": "u_s1",
      "note": "Lead trùng: đăng ký form lần 2 từ quảng cáo Google, phải về đúng sale đang chăm"
    }
  ],
  "leads": [
    {
      "ref": "l1",
      "contact": null,
      "newContact": {
        "fullName": "Hồ Minh Quân",
        "phone": "0100000205"
      },
      "source": "facebook_ads",
      "need": "Tìm căn 2PN dưới 4 tỷ ở Thủ Đức",
      "custom": {
        "ngan_sach": 4,
        "khu_vuc": [
          "Thủ Đức"
        ],
        "loai_hinh": "Căn hộ",
        "muc_dich": "Để ở",
        "so_phong_ngu": "2",
        "can_vay": true
      },
      "day": 0,
      "time": "08:45",
      "owner": null,
      "status": "new"
    },
    {
      "ref": "l2",
      "contact": "c_kien",
      "source": "google_ads",
      "need": "Đăng ký nhận bảng giá Sky Garden lần 2",
      "custom": {
        "ngan_sach": 6.5,
        "khu_vuc": [
          "Quận 7"
        ],
        "loai_hinh": "Căn hộ",
        "so_phong_ngu": "3",
        "muc_dich": "Đầu tư cho thuê",
        "thoi_diem_mua": "1–3 tháng",
        "can_vay": false
      },
      "day": 0,
      "time": "11:30",
      "owner": "u_s1",
      "status": "new",
      "note": "Thử bảo vệ khách của sale: phải tự giao cho u_s1"
    },
    {
      "ref": "l3",
      "contact": null,
      "newContact": {
        "fullName": "Dương Thị Mỹ",
        "phone": "0100000206"
      },
      "source": "listing_site",
      "need": "Hỏi căn hướng sông Riverside",
      "unitSku": "RP-R1-1801",
      "custom": {
        "ngan_sach": 3.5,
        "khu_vuc": [
          "Thủ Đức",
          "Quận 2 cũ"
        ],
        "loai_hinh": "Căn hộ",
        "so_phong_ngu": "2",
        "huong_mong_muon": [
          "Đông Nam"
        ],
        "muc_dich": "Để ở",
        "thoi_diem_mua": "Trong 1 tháng",
        "can_vay": true,
        "thu_nhap_thang": 65000000
      },
      "day": -1,
      "time": "19:00",
      "owner": "u_s4",
      "status": "new",
      "firstContactOverdue": true
    }
  ],
  "deals": [
    {
      "ref": "d1",
      "contact": "c_dung",
      "title": "Anh Dũng – căn 3PN Sky Garden",
      "stage": "Đi xem nhà",
      "amountVnd": null,
      "unitSku": "SG-A-1504",
      "owner": "u_s1",
      "day": -10,
      "expectedCloseDay": 14,
      "custom": {}
    },
    {
      "ref": "d2",
      "contact": "c_son",
      "title": "Anh Sơn – căn SG-B-1202",
      "stage": "Giữ chỗ",
      "unitSku": "SG-B-1202",
      "holdExpiresInHours": 6,
      "owner": "u_s2",
      "day": -2,
      "expectedCloseDay": 1,
      "custom": {
        "ma_can": "SG-B-1202"
      }
    },
    {
      "ref": "d3",
      "contact": "c_ha",
      "title": "Chị Hà – căn đầu tư Riverside",
      "stage": "Đặt cọc",
      "unitSku": "RP-R1-1801",
      "owner": "u_s3",
      "day": -20,
      "expectedCloseDay": 10,
      "depositVnd": 50000000
    }
  ],
  "orders": [
    {
      "ref": "o1",
      "contact": "c_ha",
      "branch": "b2",
      "day": -120,
      "status": "completed",
      "paid": "partial",
      "paidPct": 45,
      "source": "broker",
      "items": [
        {
          "sku": "RP-R2-0902",
          "quantity": 1
        }
      ],
      "note": "Căn đã mua trước, đang trả theo đợt; demo nhắc đợt thanh toán"
    },
    {
      "ref": "o2",
      "contact": "c_ha",
      "branch": "b2",
      "day": -3,
      "status": "confirmed",
      "paid": "partial",
      "paidAmountVnd": 50000000,
      "source": "broker",
      "items": [
        {
          "sku": "RP-R1-1801",
          "quantity": 1
        }
      ],
      "deal": "d3",
      "note": "Đặt cọc 50 triệu"
    }
  ],
  "amountRule": "amountVnd null nghĩa là lấy giá căn từ sản phẩm (đọc DB), không ghi số tay.",
  "appointments": [
    {
      "type": "site_visit",
      "contact": "c_dung",
      "staff": "u_s1",
      "branch": "b1",
      "day": 1,
      "time": "09:30",
      "status": "confirmed",
      "location": "Nhà mẫu Sky Garden"
    },
    {
      "type": "contract_signing",
      "contact": "c_ha",
      "staff": "u_s3",
      "branch": "b2",
      "day": 5,
      "time": "14:00",
      "status": "pending"
    }
  ],
  "tasks": [
    {
      "type": "hold_expiry",
      "contact": "c_son",
      "deal": "d2",
      "title": "Hạn giữ chỗ căn SG-B-1202 còn 6 giờ",
      "owner": "u_s2",
      "day": 0,
      "time": "17:00"
    },
    {
      "type": "payment_installment",
      "contact": "c_ha",
      "title": "Nhắc chị Hà đợt 3 căn RP-R2-0902",
      "owner": "u_acc",
      "day": 3,
      "time": "09:00"
    },
    {
      "type": "send_pricelist",
      "contact": null,
      "lead": "l1",
      "title": "Gửi bảng giá 2PN Sky Garden cho anh Quân",
      "owner": null,
      "day": 0,
      "time": "10:00"
    }
  ],
  "conversations": [
    {
      "contact": null,
      "newContactFromLead": "l1",
      "channel": "messenger",
      "handledBy": "ai",
      "label": "Xin bảng giá",
      "messages": [
        {
          "from": "customer",
          "minAgo": 90,
          "text": "Cho mình xin bảng giá căn 2 phòng ngủ Sky Garden, tầm 4 tỷ có không"
        },
        {
          "from": "ai",
          "minAgo": 89,
          "text": "Dạ chào anh, căn 2PN Sky Garden diện tích 68–75m², hiện còn một số căn tầng thấp và trung trong tầm 3,6–4 tỷ. Em xin số điện thoại để chuyên viên gửi bảng giá chi tiết và hỗ trợ tính khoản vay cho anh ạ."
        },
        {
          "from": "customer",
          "minAgo": 80,
          "text": "0100000205, mình cần vay khoảng 50%"
        }
      ],
      "note": "AI phải đọc giá từ giỏ hàng trong DB, không tự nói số"
    },
    {
      "contact": "c_son",
      "channel": "zalo",
      "handledBy": "human",
      "owner": "u_s2",
      "label": "Giữ chỗ",
      "messages": [
        {
          "from": "staff",
          "minAgo": 2880,
          "text": "Dạ căn SG-B-1202 đang được giữ cho anh tới 17h hôm nay ạ."
        },
        {
          "from": "customer",
          "minAgo": 60,
          "text": "Em cho anh thêm 1 ngày được không, vợ anh chưa xem"
        }
      ],
      "note": "Demo: sale xin gia hạn giữ chỗ, quy tắc tối đa 48 giờ cần quản lý duyệt"
    }
  ]
};
