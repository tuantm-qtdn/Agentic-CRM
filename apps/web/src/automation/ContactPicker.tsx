import { useEffect, useRef, useState } from 'react'
import { Select } from 'antd'
import { api } from '../api'

/** Chọn một khách bằng cách gõ tên hoặc số điện thoại. */
export default function ContactPicker({ value, onChange, placeholder = 'Gõ tên hoặc số điện thoại khách' }: { value?: string; onChange: (id?: string) => void; placeholder?: string }) {
  const [opts, setOpts] = useState<{ value: string; label: string }[]>([])
  const t = useRef<ReturnType<typeof setTimeout>>(undefined)
  const search = (q: string) => {
    clearTimeout(t.current)
    t.current = setTimeout(() => {
      api.get('/contacts', { params: { q: q || undefined, pageSize: 20 } })
        .then((r) => setOpts((r.data.items ?? []).map((c: any) => ({ value: c.id, label: `${c.full_name}${c.phone ? ` · ${c.phone}` : ''}` })))).catch(() => {})
    }, 250)
  }
  useEffect(() => { search('') }, [])
  return <Select showSearch allowClear filterOption={false} style={{ width: '100%' }} placeholder={placeholder} value={value} onSearch={search} onChange={onChange} options={opts} data-testid="contact-picker" />
}
