// Bộ tên, đường phố để sinh khách mẫu hàng loạt.
export const SAMPLE_NAMES = {
  "note": "Dùng để sinh khách mẫu hàng loạt. Ghép họ + tên đệm + tên theo giới; địa chỉ = số nhà + đường + quận. SĐT 0100xxxxxx, email không dấu @example.vn.",
  "familyNames": [
    "Nguyễn",
    "Trần",
    "Lê",
    "Phạm",
    "Hoàng",
    "Huỳnh",
    "Phan",
    "Vũ",
    "Võ",
    "Đặng",
    "Bùi",
    "Đỗ",
    "Hồ",
    "Ngô",
    "Dương",
    "Lý",
    "Trịnh",
    "Đinh",
    "Mai",
    "Tạ"
  ],
  "female": {
    "middle": [
      "Thị",
      "Ngọc",
      "Thu",
      "Thanh",
      "Minh",
      "Bảo",
      "Khánh",
      "Phương",
      "Hải",
      "Mỹ"
    ],
    "given": [
      "Lan",
      "Hoa",
      "Mai",
      "Hương",
      "Trang",
      "Linh",
      "Ngân",
      "Thảo",
      "Vy",
      "Anh",
      "Hà",
      "Yến",
      "Nhung",
      "Quỳnh",
      "Phượng",
      "Diệp",
      "Châu",
      "Uyên",
      "Hạnh",
      "Tâm"
    ]
  },
  "male": {
    "middle": [
      "Văn",
      "Minh",
      "Quốc",
      "Đức",
      "Thành",
      "Hữu",
      "Gia",
      "Hoàng",
      "Tuấn",
      "Công"
    ],
    "given": [
      "Minh",
      "Hùng",
      "Dũng",
      "Nam",
      "Long",
      "Phúc",
      "Khang",
      "Huy",
      "Tùng",
      "Sơn",
      "Quân",
      "Bình",
      "Tài",
      "Thắng",
      "Hiếu",
      "Đạt",
      "Vinh",
      "Trung",
      "Kiên",
      "Lộc"
    ]
  },
  "addresses": {
    "hcm": {
      "streets": [
        "Nguyễn Trãi",
        "Lê Văn Sỹ",
        "Cách Mạng Tháng Tám",
        "Nguyễn Thị Minh Khai",
        "Phan Xích Long",
        "Hoàng Văn Thụ",
        "Điện Biên Phủ",
        "Võ Văn Tần",
        "Nguyễn Văn Linh",
        "Quang Trung"
      ],
      "districts": [
        "Quận 1",
        "Quận 3",
        "Quận 7",
        "Quận 10",
        "Quận Bình Thạnh",
        "Quận Phú Nhuận",
        "Quận Tân Bình",
        "Quận Gò Vấp",
        "TP Thủ Đức"
      ]
    },
    "hn": {
      "streets": [
        "Láng Hạ",
        "Kim Mã",
        "Trần Duy Hưng",
        "Nguyễn Chí Thanh",
        "Xã Đàn",
        "Cầu Giấy",
        "Hoàng Quốc Việt",
        "Nguyễn Trãi",
        "Giải Phóng",
        "Lạc Long Quân"
      ],
      "districts": [
        "Ba Đình",
        "Đống Đa",
        "Cầu Giấy",
        "Thanh Xuân",
        "Hai Bà Trưng",
        "Tây Hồ",
        "Hoàng Mai",
        "Nam Từ Liêm"
      ]
    }
  },
  "distribution": {
    "femaleShare": {
      "spa": 0.85,
      "clinic": 0.55,
      "retail": 0.75,
      "furniture": 0.45,
      "real_estate": 0.4
    },
    "duplicatePairs": 2,
    "duplicateNote": "Sinh 2 cặp khách trùng (cùng SĐT khác cách viết tên, hoặc cùng tên khác SĐT) để thử gộp trùng M2."
  }
} as const;
