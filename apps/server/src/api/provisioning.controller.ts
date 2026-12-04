import { Body, Controller, Headers, HttpCode, Inject, Post } from '@nestjs/common';
import { withSystem, type Db } from '@crm/db';
import { signupTenant, SignupTenantInput, verifyServiceKey } from '@crm/domain';
import { ApiDoc, DB, Public } from '@crm/nest-common';
import { z } from 'zod';

/** Phạm vi của khóa dịch vụ được phép tạo cửa hàng. */
export const PROVISION_SCOPE = 'tenant:provision';

const ProvisionResult = z.object({
  created: z.boolean().describe('false = cửa hàng đã tạo từ lần gọi trước với cùng externalRef'),
  tenant: z.object({ id: z.string().uuid(), slug: z.string(), name: z.string() }),
  owner: z.object({ id: z.string().uuid(), email: z.string() }).nullable(),
});

/**
 * API cho hệ thống bên ngoài (M1 Q1): tạo cửa hàng mới.
 * Xác thực bằng khóa dịch vụ trong header `X-Service-Key` (tạo bằng `pnpm --filter @crm/db cli service-key <tên>`).
 * Gọi lại cùng `externalRef` trả về cửa hàng đã tạo, an toàn khi hệ thống gọi thử lại.
 */
@Controller('provisioning')
export class ProvisioningController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public() @Post('tenants') @HttpCode(200)
  @ApiDoc({ summary: 'Tạo cửa hàng mới (hệ thống bên ngoài, header X-Service-Key)', body: SignupTenantInput, response: ProvisionResult })
  async createTenant(@Headers('x-service-key') key: string | undefined, @Body() body: unknown) {
    await withSystem(this.db, (tx) => verifyServiceKey(tx, key, PROVISION_SCOPE));
    const input = SignupTenantInput.parse(body);
    return withSystem(this.db, (tx) => signupTenant(tx, input, { type: 'integration', id: 'provisioning' }));
  }
}
