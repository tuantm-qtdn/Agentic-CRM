import { apiAs, expect, loginPage, test, tokenFor, uniq } from './fixtures';

const money = (n: number) => `${n.toLocaleString('vi-VN')} ₫`

/**
 * M12a "Xong khi": kế toán thu đủ một đơn thì thấy nháp, bấm phát hành ra số hoá đơn (giả lập), khách nhận email;
 * hoàn 50% thì có nháp điều chỉnh giảm; sale không thấy nút Phát hành; bấm phát hành hai lần vẫn một hoá đơn.
 */
test('hoá đơn điện tử: thu đủ có nháp, kế toán phát hành, hoàn 50% có nháp điều chỉnh, sale chỉ thấy đã xuất hay chưa', async ({ page, request, consoleErrors: _ }) => {
  const owner = apiAs(request, await tokenFor(request))
  const u = uniq()
  const before = await owner.get('/invoices/settings')
  await owner.put('/invoices/settings', { ...before.settings, enabled: true, mode: 'draft', series: 'C26TAA', templateCode: '1' })
  try {
    const accEmail = `ketoan.${u}@shop-demo.vn`
    const saleEmail = `sale.${u}@shop-demo.vn`
    await owner.post('/admin/users', { email: accEmail, fullName: `Kế toán ${u}`, role: 'accountant' })
    const sale = await owner.post('/admin/users', { email: saleEmail, fullName: `Sale ${u}`, role: 'sales' })
    const product = await owner.post('/products', { sku: `HD-${u}`, name: `Bàn ủi ${u}`, priceVnd: 400_000, vatRate: 10, openingStock: 20 })
    const contact = await owner.post('/contacts', { fullName: `Chị Ngọc ${u}`, phone: `07${String(Date.now()).slice(-8)}`, email: `ngoc.${u}@vidu.vn` })
    // Sale mặc định chỉ thấy khách mình phụ trách: giao khách cho sale
    await owner.patch(`/contacts/${contact.id}`, { ownerId: sale.user?.id ?? sale.id })
    const order = await owner.post('/orders', { contactId: contact.id, items: [{ productId: product.id, quantity: 2 }] })
    await owner.post(`/orders/${order.id}/confirm`, {})
    const o = await owner.get(`/orders/${order.id}`)

    const accToken = await tokenFor(request, accEmail)
    const acc = apiAs(request, accToken)
    await acc.post(`/orders/${order.id}/payments`, { amountVnd: Number(o.total_vnd), method: 'cash' })

    // Kế toán: trang Hoá đơn có nháp của đơn, bấm Phát hành
    await loginPage(page, accToken)
    await page.goto(`/invoices?q=${order.code}`)
    const row = page.locator('.ant-table-row', { hasText: order.code })
    await expect(row).toContainText('Nháp')
    await row.click()
    const drawer = page.locator('.invoice-drawer')
    await expect(drawer.locator('.invoice-buyer')).toContainText(`Chị Ngọc ${u}`)
    await expect(drawer.locator('.invoice-total')).toHaveText(money(Number(o.total_vnd)))
    await drawer.getByRole('button', { name: 'Phát hành' }).click()
    await expect(page.locator('.ant-message', { hasText: 'Đã phát hành hoá đơn số' })).toContainText(`ngoc.${u}@vidu.vn`)
    await expect(drawer.locator('.ant-drawer-title')).toContainText('Đã phát hành')
    await expect(drawer.getByRole('button', { name: 'Phát hành' })).toHaveCount(0)

    // Gọi phát hành lần nữa qua API: vẫn đúng một hoá đơn, cùng số
    const list = await acc.get('/invoices', { orderId: order.id })
    expect(list.items).toHaveLength(1)
    const again = await acc.post(`/invoices/${list.items[0].id}/issue`, {})
    expect(again.invoice_no).toBe(list.items[0].invoice_no)
    // Email hoá đơn đã vào hàng gửi
    const emails = await owner.get('/email', { q: `ngoc.${u}@vidu.vn` })
    expect(emails.items.some((e: any) => /hoá đơn điện tử số/.test(e.subject))).toBeTruthy()

    // Hoàn 50%: có nháp điều chỉnh giảm
    const half = Math.round(Number(o.total_vnd) / 2)
    await acc.post(`/orders/${order.id}/refunds`, { amountVnd: half, method: 'cash', note: 'Khách trả một bàn ủi' })
    await page.goto(`/invoices?q=${order.code}`)
    await expect(page.locator('.ant-table-row', { hasText: 'Điều chỉnh giảm' })).toContainText((-half).toLocaleString('vi-VN'))

    // Sale: chi tiết đơn chỉ thấy "Đã xuất", không có nút phát hành, không có menu Hoá đơn
    await page.context().clearCookies()
    const salePage = await page.context().newPage()
    await loginPage(salePage, await tokenFor(request, saleEmail))
    await salePage.goto(`/orders?open=${order.id}`)
    await expect(salePage.locator('.order-invoice')).toContainText('Đã xuất')
    await expect(salePage.locator('.order-invoice a')).toHaveCount(0)
    await expect(salePage.getByRole('menuitem', { name: 'Hoá đơn điện tử' })).toHaveCount(0)
    await salePage.close()
  } finally {
    await owner.put('/invoices/settings', before.settings)
  }
})
