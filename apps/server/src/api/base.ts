import { Inject } from '@nestjs/common';
import type { Principal } from '@crm/auth';
import { withTenant, type Db, type Tx } from '@crm/db';
import { DB } from '@crm/nest-common';

/** Controller nghiệp vụ: mọi truy vấn chạy trong transaction gắn tenant của người gọi (RLS). */
export abstract class TenantController {
  constructor(@Inject(DB) protected readonly db: Db) {}
  protected tx<T>(p: Principal, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.db, p.tenantId, fn);
  }
}
