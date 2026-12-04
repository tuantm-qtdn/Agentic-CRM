import { createDb } from './client';
import { migrate } from './migrator';
import { createHash, randomBytes } from 'node:crypto';
import { seedDemo } from './seed';
import { newId, withSystem } from './client';

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const db = createDb({ max: 2 });
  try {
    if (cmd === 'migrate') {
      const applied = await migrate(db, { citus: process.env.CITUS_ENABLED === 'true', log: console.log });
      console.log(applied.length ? `Xong, ${applied.length} migration.` : 'Không có migration mới.');
    } else if (cmd === 'seed') {
      console.log(`Đã seed tenant demo ${await seedDemo(db)}`);
    } else if (cmd === 'service-key') {
      // Khóa dịch vụ cho hệ thống bên ngoài (API tạo cửa hàng). In ra một lần, DB chỉ lưu SHA-256.
      const name = process.argv[3];
      const scopes = (process.argv[4] ?? 'tenant:provision').split(',');
      if (!name) throw new Error('Dùng: cli.js service-key <tên> [phạm vi,...]');
      const key = `crmsk_${randomBytes(24).toString('base64url')}`;
      await withSystem(db, (tx) => tx.insertInto('service_keys').values({ id: newId(), name, key_hash: createHash('sha256').update(key).digest('hex'), scopes }).execute());
      console.log(`Khóa dịch vụ "${name}" (${scopes.join(', ')}), lưu lại ngay vì không xem lại được:\n${key}`);
    } else {
      console.error('Dùng: cli.js migrate | seed | service-key <tên> [phạm vi]');
      process.exitCode = 1;
    }
  } finally {
    await db.destroy();
  }
}

void main();
