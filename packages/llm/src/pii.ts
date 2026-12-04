/**
 * Che dữ liệu cá nhân trước khi gửi LLM (Luật BVDLCN). Thay bằng token, giữ bảng ánh xạ trong request để khôi phục.
 */
const PATTERNS: { kind: string; re: RegExp }[] = [
  { kind: 'EMAIL', re: /[\w.+-]+@[\w-]+(\.[\w-]+)+/g },
  { kind: 'PHONE', re: /(?<!\d)(?:\+?84|0)(?:[\s.-]?\d){9}(?!\d)/g },
  { kind: 'CCCD', re: /(?<!\d)\d{12}(?!\d)/g },
  { kind: 'ACCOUNT', re: /(?<!\d)\d{13,19}(?!\d)/g },
];

export interface Masked { text: string; map: Map<string, string> }

export function maskPii(text: string, map: Map<string, string> = new Map()): Masked {
  const reverse = new Map([...map].map(([k, v]) => [v, k]));
  let out = text;
  for (const { kind, re } of PATTERNS) {
    out = out.replace(re, (m) => {
      const existing = reverse.get(m);
      if (existing) return existing;
      const token = `<${kind}_${[...map.keys()].filter((k) => k.startsWith(`<${kind}_`)).length + 1}>`;
      map.set(token, m);
      reverse.set(m, token);
      return token;
    });
  }
  return { text: out, map };
}

export function unmaskPii(text: string, map: Map<string, string>): string {
  let out = text;
  for (const [token, value] of map) out = out.split(token).join(value);
  return out;
}
