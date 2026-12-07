import { API_URL } from '../playwright.config';
import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

// PNG 1x1 để thử gửi ảnh
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('webchat: tạo kênh, khách nhắn từ widget trên web cửa hàng, nhân viên trả lời kèm ảnh, widget nhận được', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const tag = uniq();
  const name = `Web ${tag}`;

  // Tạo webchat trên trang Tích hợp, lấy mã nhúng
  await loginPage(page, token);
  await page.goto('/integrations');
  const box = page.locator('.channel-accounts')
  await box.getByRole('button', { name: 'Thêm webchat' }).click();
  await page.getByLabel('Tên webchat').fill(name);
  await page.locator('.ant-modal', { hasText: 'Thêm webchat' }).getByRole('button', { name: 'Tạo' }).click();
  const embed = (await page.locator('.webchat-embed').innerText()).trim();
  expect(embed).toContain('/webchat/widget.js');
  const tenant = /data-tenant="([^"]+)"/.exec(embed)![1]!;
  const key = /data-key="([^"]+)"/.exec(embed)![1]!;
  await page.keyboard.press('Escape');
  await expect(box.locator('tr', { hasText: name })).toContainText('Đang kết nối');

  // Web của cửa hàng (miền khác) nhúng widget. Trang giả lập không chạy trên máy local nên cần cấp quyền gọi về máy chủ local.
  await page.context().grantPermissions(['local-network-access']).catch(() => undefined);
  const shop = await page.context().newPage();
  await shop.route('http://localhost:1/shop', (r) => r.fulfill({ contentType: 'text/html', body: `<html><body><h1>Shop</h1>${embed}</body></html>` }));
  await shop.goto('http://localhost:1/shop');
  await shop.getByRole('button', { name: 'Mở chat' }).click();
  await shop.getByPlaceholder('Tên của anh/chị').fill(`Chị Lan ${tag}`);
  await shop.getByPlaceholder('Nhập tin nhắn...').fill('Shop ơi còn hàng không?');
  await shop.getByRole('button', { name: 'Gửi' }).click();
  await expect(shop.getByText('Shop ơi còn hàng không?')).toBeVisible();

  // Nhân viên thấy hội thoại theo tên kênh, trả lời kèm ảnh
  await page.goto('/inbox');
  await page.locator('.conv-item', { hasText: name }).first().click();
  await expect(page.getByText('Shop ơi còn hàng không?')).toBeVisible();
  await page.locator('input[type=file]').setInputFiles({ name: 'mau.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.locator('.ant-tag', { hasText: 'mau.png' })).toBeVisible();
  await page.getByPlaceholder(/Nhập trả lời/).fill(`Dạ còn ạ ${tag}`);
  await page.locator('.reply-send').click();
  await expect(page.getByText(`Dạ còn ạ ${tag}`)).toBeVisible();
  await expect(page.locator('.ant-tag', { hasText: 'mau.png' })).toHaveCount(0);

  // Widget nhận tin của cửa hàng (kèm ảnh tải qua link có chữ ký)
  await expect(shop.getByText(`Dạ còn ạ ${tag}`)).toBeVisible({ timeout: 15_000 });
  const img = shop.locator('img[alt="mau.png"]');
  await expect(img).toBeVisible();
  const src = await img.getAttribute('src');
  const file = await request.get(src!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toBe('image/png');
  // Sửa chữ ký thì không tải được
  expect((await request.get(src!.replace(/\/files\/([^.]+)\.([^/]+)\//, '/files/$1.AAAA$2/'))).status()).toBe(404);

  // Widget đã tải tin thì tin chuyển "đã xem"
  const conv = (await api.get('/conversations')).items.find((c: { account_name: string }) => c.account_name === name);
  await expect.poll(async () => (await api.get(`/conversations/${conv.id}/messages`)).find((m: { text: string }) => m.text === `Dạ còn ạ ${tag}`)?.status, { timeout: 15_000 }).toBe('seen');

  // Mã nhúng sai thì từ chối
  const bad = await request.post(`${API_URL}/api/v1/webchat/${tenant}/wc_sai/messages`, { data: { visitorId: 'abcdefghijklmnop', text: 'x' } });
  expect(bad.status()).toBe(404);
  expect(key).toMatch(/^wc_/);
});

test('kênh Zalo: chưa nhập ứng dụng thì nút kết nối bị khóa; nhập rồi thì hiện địa chỉ callback để khai báo', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  await loginPage(page, token);
  await page.goto('/integrations');
  const btn = page.getByRole('button', { name: 'Kết nối Zalo OA', exact: true });
  const api = apiAs(request, token);
  const { zaloPlatformReady } = await api.get('/integrations');
  if (!zaloPlatformReady) await expect(btn).toBeDisabled();
  await page.getByText('Cài đặt nâng cao và nhật ký webhook', { exact: true }).click();
  await page.locator('.integrations-messaging tr', { hasText: 'Zalo OA' }).getByRole('button', { name: 'Cấu hình' }).click();
  await expect(page.locator('.oauth-callback')).toContainText('/api/v1/channels/oauth/zalo-oa/callback');
});

test('kênh mới: tin Telegram, WhatsApp, Instagram về hộp thư có nhãn kênh; nút kết nối WhatsApp, Telegram chờ nhập thông tin', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const api = apiAs(request, token);
  const me = await api.get('/auth/me');
  const u = uniq();
  for (const [ch, name] of [['telegram', `Minh TG ${u}`], ['whatsapp', `Lan WA ${u}`], ['instagram', `Hà IG ${u}`]] as const) {
    const r = await request.post(`${API_URL}/webhooks/messaging/mock-${ch}/${me.tenantId}`, { data: { userId: `${ch}-${u}`, name, text: `Xin chào từ ${ch} ${u}` } });
    expect(r.ok(), await r.text()).toBeTruthy();
  }
  await loginPage(page, token);
  await page.goto('/inbox');
  await page.getByRole('searchbox', { name: 'Tìm hội thoại' }).fill(u);
  await page.getByRole('searchbox', { name: 'Tìm hội thoại' }).press('Enter');
  const item = page.locator('.conv-item', { hasText: `Minh TG ${u}` });
  await expect(item).toBeVisible();
  await expect(item.getByText('Telegram', { exact: true })).toBeVisible();
  await expect(page.locator('.conv-item', { hasText: `Lan WA ${u}` }).getByText('WhatsApp', { exact: true })).toBeVisible();
  await expect(page.locator('.conv-item', { hasText: `Hà IG ${u}` }).getByText('Instagram', { exact: true })).toBeVisible();

  await page.goto('/integrations');
  const { items: cfgs, metaPlatformReady, whatsappSignup } = await api.get('/integrations');
  for (const [id, label] of [['whatsapp', 'Kết nối WhatsApp'], ['telegram', 'Kết nối Telegram'], ['instagram', 'Kết nối Instagram']] as const) {
    const platformReady = id === 'whatsapp' ? whatsappSignup : id === 'instagram' && metaPlatformReady;
    if (!platformReady && !cfgs.find((c: { adapter: string; enabled: boolean }) => c.adapter === id)?.enabled) {
      await expect(page.getByRole('button', { name: label, exact: true })).toBeDisabled();
    }
  }
  await page.getByText('Cài đặt nâng cao và nhật ký webhook', { exact: true }).click();
  await page.locator('.integrations-messaging tr', { hasText: 'Telegram Bot' }).getByRole('button', { name: 'Cấu hình' }).click();
  await expect(page.locator('.direct-connect-hint')).toContainText('tự đăng ký webhook');
});

test('mở trang cấp quyền Messenger ngay từ nút Kết nối', async ({ page, request, consoleErrors: _ }) => {
  const token = await tokenFor(request);
  const integration = await apiAs(request, token).get('/integrations');
  await loginPage(page, token);
  const url = 'https://www.facebook.com/v23.0/dialog/oauth?state=crm-test';
  const cors = {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
  };
  await page.route('**/api/v1/integrations', (route) => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : route.fulfill({ headers: cors, json: { ...integration, metaPlatformReady: true, whatsappSignup: null } }));
  await page.route('**/api/v1/channels/connect/facebook?app=platform', (route) => route.request().method() === 'OPTIONS'
    ? route.fulfill({ status: 204, headers: cors })
    : route.fulfill({ headers: cors, json: { url } }));
  await page.route('https://www.facebook.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>Cấp quyền Messenger</h1>' }));
  await page.goto('/integrations');
  await expect(page.locator('.integrations-messaging')).toBeHidden();
  await page.getByRole('button', { name: 'Kết nối Messenger', exact: true }).click();
  await expect(page).toHaveURL(url);
  await expect(page.getByRole('heading', { name: 'Cấp quyền Messenger' })).toBeVisible();
});
