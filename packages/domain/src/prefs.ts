import type { Tx } from '@crm/db';
import { invalid } from './errors';
import { json } from './json';

export interface GridPref { order: string[]; hidden: string[] }
export interface UserProfile { id: string; email: string; full_name: string; role: string; ui_prefs: Record<string, unknown>; grid_prefs: Record<string, GridPref> }

const KEY = /^[a-z0-9_.:-]{1,64}$/i;
const MAX_UI = 8_000;
const MAX_GRIDS = 100;

/** Hồ sơ người đang đăng nhập kèm tùy chọn giao diện. */
export async function getUserProfile(tx: Tx, userId: string): Promise<UserProfile | undefined> {
  const u = await tx.selectFrom('users').select(['id', 'email', 'full_name', 'role', 'ui_prefs', 'grid_prefs']).where('id', '=', userId).executeTakeFirst();
  return u && { ...u, ui_prefs: (u.ui_prefs ?? {}) as Record<string, unknown>, grid_prefs: (u.grid_prefs ?? {}) as Record<string, GridPref> };
}

/** Người dùng tự đặt tên hiển thị (K7: tài khoản mới chỉ có email thì được nhắc ở lần đăng nhập đầu). */
export async function saveMyName(tx: Tx, userId: string, raw: unknown): Promise<{ fullName: string }> {
  const name = typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ') : '';
  if (name.length < 2 || name.length > 120) throw invalid('Nhập tên từ 2 đến 120 ký tự');
  if (name.includes('@')) throw invalid('Nhập tên người, không nhập email');
  await tx.updateTable('users').set({ full_name: name }).where('id', '=', userId).execute();
  return { fullName: name };
}

/** Lưu tùy chọn giao diện (theme, màu...). Chỉ nhận object nhỏ. */
export async function saveUiPrefs(tx: Tx, userId: string, prefs: unknown): Promise<void> {
  if (!prefs || typeof prefs !== 'object' || Array.isArray(prefs)) throw invalid('Tùy chọn giao diện không hợp lệ');
  if (JSON.stringify(prefs).length > MAX_UI) throw invalid('Tùy chọn giao diện quá lớn');
  await tx.updateTable('users').set({ ui_prefs: json(prefs) }).where('id', '=', userId).execute();
}

/** Lưu (pref có giá trị) hoặc xóa (pref = null) cấu hình cột của một lưới. */
export async function saveGridPref(tx: Tx, userId: string, key: string, pref: GridPref | null): Promise<Record<string, GridPref>> {
  if (!KEY.test(key)) throw invalid('Mã lưới không hợp lệ');
  const cur = (await getUserProfile(tx, userId))?.grid_prefs ?? {};
  const next = { ...cur };
  if (pref) {
    const clean = (a: unknown) => (Array.isArray(a) ? a.filter((x): x is string => typeof x === 'string').slice(0, 200) : []);
    next[key] = { order: clean(pref.order), hidden: clean(pref.hidden) };
    if (Object.keys(next).length > MAX_GRIDS) throw invalid('Quá nhiều cấu hình lưới');
  } else delete next[key];
  await tx.updateTable('users').set({ grid_prefs: json(next) }).where('id', '=', userId).execute();
  return next;
}
