/**
 * Widget webchat nhúng trên web cửa hàng (JS thuần, không thư viện). Mã khách ngẫu nhiên lưu ở localStorage;
 * hỏi tin mới 4 giây một lần khi khung chat mở, 20 giây khi thu gọn. Nội dung luôn gán bằng textContent (chống XSS).
 */
export const WEBCHAT_WIDGET_JS = String.raw`(function () {
  var s = document.currentScript; if (!s) return;
  var tenant = s.getAttribute('data-tenant'), key = s.getAttribute('data-key');
  var base = s.src.replace(/\/webchat\/widget\.js.*$/, '/webchat/' + tenant + '/' + key);
  var store = 'crm_wc_' + key, vid = localStorage.getItem(store);
  if (!vid) { vid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now()).replace(/[^A-Za-z0-9]/g, ''); localStorage.setItem(store, vid); }
  var last = null, open = false, cfg = null, seen = {}, timer = null, asked = localStorage.getItem(store + '_p') === '1';
  function el(t, css, txt) { var e = document.createElement(t); if (css) e.style.cssText = css; if (txt != null) e.textContent = txt; return e; }
  var root = el('div', 'position:fixed;right:20px;bottom:20px;z-index:2147483000;font:14px/1.4 system-ui,sans-serif');
  var btn = el('button', 'width:56px;height:56px;border-radius:50%;border:0;color:#fff;cursor:pointer;box-shadow:0 4px 12px rgba(0,0,0,.2);font-size:24px', '💬');
  btn.setAttribute('aria-label', 'Mở chat');
  var box = el('div', 'display:none;width:320px;height:440px;background:#fff;border-radius:12px;box-shadow:0 8px 24px rgba(0,0,0,.2);flex-direction:column;overflow:hidden;margin-bottom:12px');
  var head = el('div', 'padding:12px 14px;color:#fff;font-weight:600;display:flex;justify-content:space-between;align-items:center');
  var title = el('span', '', 'Chat'), close = el('button', 'background:none;border:0;color:#fff;font-size:18px;cursor:pointer', '×');
  close.setAttribute('aria-label', 'Đóng chat');
  head.appendChild(title); head.appendChild(close);
  var list = el('div', 'flex:1;overflow-y:auto;padding:10px;background:#f5f6f8');
  var info = el('div', 'display:none;padding:8px 10px;border-top:1px solid #eee;gap:6px;flex-direction:column');
  var nameIn = el('input', 'padding:6px;border:1px solid #ddd;border-radius:6px'); nameIn.placeholder = 'Tên của anh/chị';
  var phoneIn = el('input', 'padding:6px;border:1px solid #ddd;border-radius:6px'); phoneIn.placeholder = 'Số điện thoại (để cửa hàng liên hệ lại)'; phoneIn.type = 'tel';
  info.appendChild(nameIn); info.appendChild(phoneIn);
  var form = el('form', 'display:flex;border-top:1px solid #eee');
  var input = el('input', 'flex:1;border:0;padding:12px;outline:none'); input.placeholder = 'Nhập tin nhắn...'; input.maxLength = 2000;
  var send = el('button', 'border:0;background:none;padding:0 14px;cursor:pointer;font-weight:600', 'Gửi');
  form.appendChild(input); form.appendChild(send);
  box.appendChild(head); box.appendChild(list); box.appendChild(info); box.appendChild(form);
  root.appendChild(box); root.appendChild(btn);
  function bubble(from, text, att) {
    var mine = from === 'visitor';
    var row = el('div', 'display:flex;margin:4px 0;justify-content:' + (mine ? 'flex-end' : 'flex-start'));
    var b = el('div', 'max-width:78%;padding:8px 10px;border-radius:12px;white-space:pre-wrap;word-break:break-word;' + (mine ? 'color:#fff;background:' + ((cfg && cfg.color) || '#1677ff') : 'background:#fff;color:#222;border:1px solid #e5e5e5'));
    (att || []).forEach(function (a) {
      if (!a || !a.url || !/^https?:\/\//.test(a.url)) return;
      if (a.type === 'image') { var i = el('img', 'max-width:100%;border-radius:8px;display:block;margin-bottom:4px'); i.src = a.url; i.alt = a.name || 'Ảnh'; b.appendChild(i); }
      else { var l = el('a', 'display:block;color:inherit', '📎 ' + (a.name || 'Tệp')); l.href = a.url; l.target = '_blank'; l.rel = 'noopener'; b.appendChild(l); }
    });
    if (text) b.appendChild(document.createTextNode(text));
    row.appendChild(b); list.appendChild(row); list.scrollTop = list.scrollHeight;
  }
  function poll() {
    var u = base + '/messages?visitorId=' + encodeURIComponent(vid) + (last ? '&after=' + encodeURIComponent(last) : '');
    fetch(u).then(function (r) { return r.ok ? r.json() : { items: [] }; }).then(function (d) {
      (d.items || []).forEach(function (m) { if (seen[m.id]) return; seen[m.id] = 1; last = m.at; bubble(m.from, m.text, m.attachments); if (!open && m.from === 'store') btn.textContent = '💬•'; });
    }).catch(function () {}).then(schedule);
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(poll, open ? 4000 : 20000); }
  function toggle(v) {
    open = v; box.style.display = v ? 'flex' : 'none'; btn.textContent = '💬';
    info.style.display = v && cfg && cfg.askPhone && !asked ? 'flex' : 'none';
    if (v) { input.focus(); poll(); }
  }
  btn.onclick = function () { toggle(!open); };
  close.onclick = function () { toggle(false); };
  form.onsubmit = function (e) {
    e.preventDefault();
    var t = input.value.trim(); if (!t) return;
    var body = { visitorId: vid, text: t };
    if (nameIn.value.trim()) body.name = nameIn.value.trim();
    if (phoneIn.value.trim()) body.phone = phoneIn.value.trim();
    input.value = ''; send.disabled = true;
    fetch(base + '/messages', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().then(function (d) { if (!r.ok) throw new Error(d.message || 'Lỗi gửi tin'); return d; }); })
      .then(function () { if (body.phone || body.name) { asked = true; localStorage.setItem(store + '_p', '1'); info.style.display = 'none'; } poll(); })
      .catch(function (err) { bubble('store', '⚠ ' + err.message); })
      .then(function () { send.disabled = false; });
  };
  fetch(base + '/config').then(function (r) { return r.json(); }).then(function (c) {
    cfg = c; title.textContent = c.title || 'Chat';
    head.style.background = c.color; btn.style.background = c.color; send.style.color = c.color;
    if (c.greeting) { var g = el('div', 'margin:4px 0;padding:8px 10px;background:#fff;border:1px solid #e5e5e5;border-radius:12px;max-width:78%', c.greeting); list.appendChild(g); }
    document.body.appendChild(root); schedule();
  }).catch(function () {});
})();
`;
