import { WORKFLOW_TEMPLATES } from '../workflow-templates';
import { clinic } from './clinic';
import { furniture } from './furniture';
import { realEstate } from './real-estate';
import { retail } from './retail';
import { spa } from './spa';
import { IndustryPack, type IndustryKey } from './types';

export * from './types';
export { SAMPLES, SAMPLE_NAMES, type SampleFile } from './samples';

const templateKeys = new Set(WORKFLOW_TEMPLATES.map((t) => t.key));

/** Kiểm tệp gói lúc nạp module: sai định dạng hoặc trỏ tới mẫu workflow không có thì báo ngay. */
function load(raw: unknown): IndustryPack {
  const p = IndustryPack.parse(raw);
  const bad = p.workflowTemplates.filter((k) => !templateKeys.has(k));
  if (bad.length) throw new Error(`Gói ${p.key}: không có mẫu workflow ${bad.join(', ')}`);
  return p;
}

/** Các gói ngành. Thứ tự là thứ tự thẻ ở màn đăng ký; bán lẻ là gói gốc (dùng cho "Khác"). */
export const INDUSTRY_PACKS: Record<IndustryKey, IndustryPack> = {
  spa: load(spa), real_estate: load(realEstate), retail: load(retail), furniture: load(furniture), clinic: load(clinic),
};

export const industryPack = (key: string | null | undefined): IndustryPack => INDUSTRY_PACKS[key as IndustryKey] ?? INDUSTRY_PACKS.retail;

/** Danh mục ngành cho màn đăng ký. */
export const industryCatalog = () => Object.values(INDUSTRY_PACKS).map((p) => ({ key: p.key, name: p.name, description: p.description, version: p.version }));
