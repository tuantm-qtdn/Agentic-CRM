import { Inject, type OnModuleInit } from '@nestjs/common';
import { OnGatewayConnection, WebSocketGateway, WebSocketServer } from '@nestjs/websockets';
import { hostname } from 'node:os';
import type { Principal } from '@crm/auth';
import { Topics } from '@crm/contracts';
import type { EventBus } from '@crm/kafka';
import { BUS, VERIFIER } from '@crm/nest-common';
import type { Server, Socket } from 'socket.io';

const PUSHED = [Topics.MessageReceived, Topics.MessageSent, Topics.MessageFailed, Topics.AgentApprovalRequested, Topics.OrderCreated, Topics.PaymentSucceeded, Topics.VoiceCallMissed, Topics.DealStageChanged];

/**
 * Đẩy sự kiện thời gian thực tới trình duyệt theo phòng tenant.
 * Mỗi pod realtime dùng consumer group riêng (theo hostname) để mọi pod đều nhận đủ sự kiện rồi phát cho client của mình.
 * Nhiều pod: thêm socket.io Valkey adapter (xem ARCHITECTURE mục 6).
 */
@WebSocketGateway({ path: '/realtime', cors: { origin: true, credentials: true } })
export class RealtimeGateway implements OnGatewayConnection, OnModuleInit {
  @WebSocketServer() server!: Server;

  constructor(@Inject(BUS) private readonly bus: EventBus, @Inject(VERIFIER) private readonly verify: (t: string) => Promise<Principal>) {}

  async onModuleInit() {
    await this.bus.subscribe(`realtime-${hostname()}`, PUSHED, async (ev) => {
      this.server?.to(`tenant:${ev.tenantId}`).emit('event', { type: ev.type, data: ev.data, occurredAt: ev.occurredAt });
    });
  }

  async handleConnection(client: Socket) {
    try {
      const token = (client.handshake.auth?.token as string | undefined) ?? '';
      const p = await this.verify(token);
      await client.join(`tenant:${p.tenantId}`);
    } catch {
      client.disconnect(true);
    }
  }
}
