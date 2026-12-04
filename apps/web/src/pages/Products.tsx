import { Tag } from 'antd'
import { PageTitle } from '../components/common'
import { GridTable } from '../components/GridTable'
import { num, vnd } from '../format'
import { useLoad } from '../useLoad'

export default function Products() {
  const { data, loading } = useLoad<any[]>('/products')
  return (
    <>
      <PageTitle title="Sản phẩm & tồn kho" sub="Danh mục giá dùng cho đơn hàng và cho AI Agent tư vấn" />
      <GridTable gridKey="products" rowKey="id" size="small" loading={loading} dataSource={data} pagination={{ pageSize: 50, showSizeChanger: false }}
        columns={[
          { key: 'sku', title: 'Mã SKU', dataIndex: 'sku', width: 140 },
          { key: 'name', title: 'Tên sản phẩm', dataIndex: 'name' },
          { key: 'priceVnd', title: 'Đơn giá', dataIndex: 'priceVnd', align: 'right', width: 150, render: vnd },
          { key: 'stock', title: 'Tồn kho', dataIndex: 'stock', align: 'right', width: 110, render: (v) => v > 0 ? num(v) : <Tag color="error">Hết hàng</Tag> },
        ]} />
    </>
  )
}
