import { useEffect, useRef, useState } from 'react'
import { Select, type SelectProps } from 'antd'
import { api } from '../api'

type Opt = { value: string; label: string }

/** Ô chọn khách hàng tìm trên server (tên có/không dấu, SĐT, email); không tải cả danh sách khách. */
export function ContactSelect(props: Omit<SelectProps<string>, 'options' | 'onSearch' | 'showSearch' | 'filterOption'>) {
  const [opts, setOpts] = useState<Opt[]>([])
  const [loading, setLoading] = useState(false)
  // Gõ SĐT không ra khách trong phạm vi của mình: hỏi xem SĐT đã thuộc khách người khác phụ trách chưa
  const [taken, setTaken] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const seq = useRef(0)

  const search = (q: string) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(async () => {
      const my = ++seq.current
      setLoading(true)
      try {
        const r = await api.get<any[]>('/contacts/lookup', { params: q ? { q } : {} })
        if (my !== seq.current) return
        setOpts(r.data.map((c) => ({ value: c.id, label: c.phone ? `${c.full_name} · ${c.phone}` : c.full_name })))
        setTaken(null)
        if (!r.data.length && /^[+\d\s.-]{9,}$/.test(q.trim())) {
          const t = await api.get<{ taken: boolean; message: string | null }>('/contacts/phone-owner', { params: { phone: q.trim() } }).catch(() => undefined)
          if (my === seq.current && t?.data.taken) setTaken(t.data.message)
        }
      } finally { if (my === seq.current) setLoading(false) }
    }, 250)
  }
  useEffect(() => { search(''); return () => clearTimeout(timer.current) }, [])

  // Giá trị đang chọn không có trong kết quả tìm (ví dụ mở form sửa) thì nạp nhãn riêng.
  useEffect(() => {
    const v = props.value
    if (!v || opts.some((o) => o.value === v)) return
    api.get(`/contacts/${v}`).then((r) => setOpts((o) => [{ value: v, label: r.data.full_name }, ...o])).catch(() => undefined)
  }, [props.value]) // eslint-disable-line react-hooks/exhaustive-deps

  return <Select showSearch={{ filterOption: false, onSearch: search }} loading={loading} options={opts} placeholder="Gõ tên, SĐT hoặc email" notFoundContent={loading ? 'Đang tìm…' : taken ? <span className="contact-phone-taken">{taken}</span> : 'Không có khách phù hợp'} {...props} />
}
