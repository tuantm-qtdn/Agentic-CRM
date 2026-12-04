import { Button, Space, Typography } from 'antd'
import { CheckOutlined, CloseOutlined } from '@ant-design/icons'
import { api, call } from '../../api'
import { PageTitle } from '../../components/common'
import { GridTable } from '../../components/GridTable'
import { dt, RISK, StatusTag } from '../../format'
import { useLoad } from '../../useLoad'
import { useRealtime } from '../../realtime'

/** Hàng chờ duyệt: hành động agent muốn làm nhưng vượt mức tự chủ (vd tạo đơn, giảm giá). */
export default function Approvals() {
  const { data, loading, reload } = useLoad<any[]>('/approvals')
  useRealtime((e) => { if (e.type.startsWith('agent.')) void reload() })
  const decide = (id: string, approve: boolean) => call(api.post(`/approvals/${id}/decide`, { approve }), approve ? 'Đã duyệt' : 'Đã từ chối').then(reload)
  return (
    <>
      <PageTitle title="Hàng chờ duyệt" sub="Agent dừng lại và chờ nhân viên quyết định trước khi thực hiện" />
      <GridTable gridKey="approvals" rowKey="id" size="small" loading={loading} dataSource={data} pagination={false} locale={{ emptyText: 'Không có yêu cầu nào' }}
        columns={[
          { key: 'created_at', title: 'Thời gian', dataIndex: 'created_at', width: 150, render: dt },
          { key: 'tool', title: 'Hành động', dataIndex: 'tool', width: 200 },
          { key: 'risk', title: 'Rủi ro', dataIndex: 'risk', width: 120, render: (v) => <StatusTag map={RISK} value={v} /> },
          { key: 'args', title: 'Tham số', dataIndex: 'args', render: (v) => <Typography.Text code style={{ fontSize: 12, wordBreak: 'break-all' }}>{JSON.stringify(v)}</Typography.Text> },
          { key: 'act', width: 200, render: (_, a: any) => <Space>
            <Button size="small" type="primary" icon={<CheckOutlined />} onClick={() => decide(a.id, true)}>Duyệt</Button>
            <Button size="small" danger icon={<CloseOutlined />} onClick={() => decide(a.id, false)}>Từ chối</Button>
          </Space> },
        ]} />
    </>
  )
}
