import type { AnyProvider, IntegrationKind } from './types';

/** Registry adapter: mỗi tenant chọn adapter theo (kind, id) trong bảng integration_configs. */
export class IntegrationRegistry {
  private readonly adapters = new Map<string, AnyProvider>();

  register(adapter: AnyProvider): this {
    const key = `${adapter.kind}/${adapter.id}`;
    if (this.adapters.has(key)) throw new Error(`Adapter ${key} đã đăng ký`);
    this.adapters.set(key, adapter);
    return this;
  }

  get<T extends AnyProvider>(kind: IntegrationKind, id: string): T {
    const a = this.adapters.get(`${kind}/${id}`);
    if (!a) throw new Error(`Không có adapter ${kind}/${id}`);
    return a as T;
  }

  list(kind?: IntegrationKind): AnyProvider[] {
    return [...this.adapters.values()].filter((a) => !kind || a.kind === kind);
  }
}
