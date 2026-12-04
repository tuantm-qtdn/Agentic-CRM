// Tránh nháy trắng khi người dùng đã chọn giao diện tối: tô nền trước khi ứng dụng tải xong.
// (Tệp riêng vì CSP chặn script nội tuyến; theme.ts/applyCssVars sẽ ghi đè đầy đủ sau đó.)
try {
  var u = JSON.parse(localStorage.getItem('crm_ui') || 'null') || {}
  var d = u.mode === 'dark' || (u.mode === 'custom' && u.base === 'dark') || (u.mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  if (d) {
    var r = document.documentElement
    r.dataset.theme = 'dark'; r.style.background = '#0A1321'; r.style.colorScheme = 'dark'
  }
} catch (e) { /* bỏ qua */ }
