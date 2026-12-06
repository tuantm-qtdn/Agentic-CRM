import { useEffect, useState } from 'react'
import { Image } from 'antd'
import { PaperClipOutlined } from '@ant-design/icons'
import { api, errorText } from '../api'
import { message } from '../feedback'

/** Tải tệp trong kho CRM qua API (có kiểm quyền và token đăng nhập), không dùng link công khai. */
const blobOf = async (id: string) => (await api.get<Blob>(`/attachments/${id}/download`, { params: { inline: 1 }, responseType: 'blob' })).data

/** Ảnh trong kho CRM (tệp khách gửi qua WhatsApp, Telegram) */
export function AuthImage({ id, alt, width = 180 }: { id: string; alt?: string; width?: number }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    let url: string | undefined
    let live = true
    blobOf(id).then((b) => { url = URL.createObjectURL(b); if (live) setSrc(url) }).catch(() => undefined)
    return () => { live = false; if (url) URL.revokeObjectURL(url) }
  }, [id])
  return src ? <Image src={src} alt={alt ?? 'Ảnh'} width={width} style={{ borderRadius: 8 }} className="auth-image" /> : <i>[Đang tải ảnh]</i>
}

/** Link mở tệp trong kho CRM (PDF mở ở tab mới, loại khác tải về) */
export function AuthFileLink({ id, name }: { id: string; name?: string }) {
  const open = async () => {
    try {
      const url = URL.createObjectURL(await blobOf(id))
      const a = document.createElement('a')
      a.href = url; a.target = '_blank'; a.rel = 'noopener'; a.download = name ?? 'tep'
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) { message.error(errorText(e)) }
  }
  return <a onClick={open} className="auth-file" style={{ color: 'inherit' }}><PaperClipOutlined /> {name ?? 'Tệp'}</a>
}
