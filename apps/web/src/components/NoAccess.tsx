import type { ReactNode } from 'react'
import { Button, Result } from 'antd'
import { Link } from 'react-router-dom'
import { can, useAuth } from '../auth'

/** Trang khi người dùng không có quyền (K9): thay cho trang trắng hoặc lỗi kỹ thuật. */
export function NoAccess() {
  return <Result status="403" className="no-access" title="Bạn chưa có quyền xem mục này"
    subTitle="Hỏi chủ cửa hàng cấp quyền ở Quản trị > Vai trò nếu bạn cần dùng mục này."
    extra={<Link to="/"><Button type="primary">Về trang chính</Button></Link>} />
}

/** Bọc một trang: cần có ít nhất một trong các quyền thì mới hiện trang. */
export function RequirePerm({ any, children }: { any: string[]; children: ReactNode }) {
  const { me } = useAuth()
  return any.some((p) => can(me, p)) ? <>{children}</> : <NoAccess />
}
