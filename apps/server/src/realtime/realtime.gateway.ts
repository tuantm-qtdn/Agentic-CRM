import { Inject, type OnModuleInit } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { hostname } from 'node:os';
import type { Principal } from '@crm/auth';
import { Topics } from '@crm/contracts';
import type { EventBus } from '@crm/kafka';
import type { Db } from '@crm/db';
import { BUS, CONFIG, DB, resolvePrincipal, VERIFIER, type AppConfig } from '@crm/nest-common';
import type { Server, Socket } from 'socket.io';

const PUSHED = [Topics.MessageReceived, Topics.MessageSent, Topics.MessageFailed, Topics.ConversationUpdated, Topics.AgentApprovalRequested, Topics.OrderCreated, Topics.PaymentSucceeded, Topics.VoiceCallStarted, Topics.VoiceCallAnswered, Topics.VoiceCallEnded, Topics.VoiceCallMissed, Topics.DealStageChanged, Topics.DealCreated, Topics.DealClosed, Topics.LeadCreated, Topics.LeadUpdated];

/**
 * Đẩy sự kiện thời gian thực tới trình duyệt theo phòng tenant.
 * Mỗi pod realtime dùng consumer group riêng (theo hostname) để mọi pod đều nhận đủ sự kiện rồi phát cho client của mình.
 * Nhiều pod: thêm socket.io Valkey adapter (xem ARCHITECTURE mục 6).
 */
@WebSocketGateway({ path: '/realtime', cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection, OnModuleInit {
  @WebSocketServer() server!: Server;

  constructor(
    @Inject(BUS) private readonly bus: EventBus,
    @Inject(VERIFIER) private readonly verify: (t: string) => Promise<Principal>,
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly cfg: AppConfig,
  ) {}

  async onModuleInit() {
    await this.bus.subscribe(`realtime-${hostname()}`, PUSHED, async (ev) => {
      this.server?.to(`tenant:${ev.tenantId}`).emit('event', { type: ev.type, data: ev.data, occurredAt: ev.occurredAt });
    });
  }

  async handleConnection(client: Socket) {
    try {
      const token = (client.handshake.auth?.token as string | undefined) ?? '';
      const tenant = client.handshake.auth?.tenantId as string | undefined;
      // Cùng luật chọn cửa hàng và kiểm tra thành viên như API HTTP (tài khoản khóa/nghỉ việc bị ngắt).
      const p = await resolvePrincipal(this.db, this.cfg, await this.verify(token), tenant || undefined);
      await client.join(`tenant:${p.tenantId}`);
    } catch {
      client.disconnect(true);
    }
  }
}
