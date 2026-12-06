import { test } from 'node:test'
import assert from 'node:assert/strict'
import { contrast, menuPalette, MIN_TEXT_CONTRAST, type MenuBase } from '../src/menuColors.ts'

const BASE: MenuBase = { surface: '#FFFFFF', nav: '#304964', navIcon: '#425B76', subtle: '#637991', hover: '#F5F9FE', line: '#D9E5F2', p: '#0755B7', p100: '#E3F0FF' }
const NONE = { menu_bg: null, menu_text: null, menu_active: null }

test('không chọn gì thì menu giữ đúng màu mặc định', () => {
  const m = menuPalette(BASE, NONE)
  assert.deepEqual(
    { bg: m.bg, text: m.text, icon: m.icon, hover: m.hover, selBg: m.selBg, selText: m.selText, bar: m.bar, adj: m.textAdjusted },
    { bg: '#FFFFFF', text: '#304964', icon: '#425B76', hover: '#F5F9FE', selBg: '#E3F0FF', selText: '#0755B7', bar: '#0755B7', adj: false },
  )
})

test('đổi nền menu sang màu tối thì chữ tự chuyển sang màu đọc được', () => {
  const m = menuPalette(BASE, { ...NONE, menu_bg: '#0f1e36' })
  assert.equal(m.bg, '#0F1E36')
  assert.ok(contrast(m.text, m.bg) >= MIN_TEXT_CONTRAST)
  assert.ok(contrast(m.selText, m.selBg) >= MIN_TEXT_CONTRAST)
  assert.equal(m.textAdjusted, false)
})

test('màu chữ quá giống màu nền thì được tự chỉnh và báo lại', () => {
  const m = menuPalette(BASE, { ...NONE, menu_bg: '#1E293B', menu_text: '#334155' })
  assert.ok(contrast(m.text, m.bg) >= MIN_TEXT_CONTRAST)
  assert.equal(m.textAdjusted, true)
})

test('màu chữ đủ tương phản thì giữ nguyên', () => {
  const m = menuPalette(BASE, { ...NONE, menu_bg: '#0F1E36', menu_text: '#FFD166' })
  assert.equal(m.text, '#FFD166')
  assert.equal(m.textAdjusted, false)
})

test('mục đang chọn: chữ trắng trên nền đậm, chữ sẫm trên nền nhạt', () => {
  const dark = menuPalette(BASE, { ...NONE, menu_active: '#15803D' })
  assert.equal(dark.selBg, '#15803D')
  assert.equal(dark.selText, '#FFFFFF')
  const light = menuPalette(BASE, { ...NONE, menu_active: '#FDE68A' })
  assert.equal(light.selText, '#102643')
  for (const m of [dark, light]) assert.ok(contrast(m.selText, m.selBg) >= MIN_TEXT_CONTRAST)
})

test('mục đang chọn trùng màu nền menu thì vạch nhấn dùng màu chữ', () => {
  const m = menuPalette(BASE, { menu_bg: '#0755B7', menu_text: null, menu_active: '#0755B7' })
  assert.equal(m.bar, m.text)
})
