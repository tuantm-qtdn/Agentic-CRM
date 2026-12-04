/** Chuẩn hóa SĐT Việt Nam về dạng 0xxxxxxxxx (SĐT là khóa định danh khách thực tế ở VN). */
export function normalizeVnPhone(input: string | null | undefined): string | null {
  if (!input) return null;
  let d = input.replace(/[^\d+]/g, '');
  if (d.startsWith('+84')) d = '0' + d.slice(3);
  else if (d.startsWith('84') && d.length === 11) d = '0' + d.slice(2);
  return /^0\d{9}$/.test(d) ? d : null;
}

/** Bỏ dấu tiếng Việt để tìm kiếm khi khách gõ không dấu. */
export function removeVietnameseTones(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}
