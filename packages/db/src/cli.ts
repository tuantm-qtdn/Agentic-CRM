import { createDb } from './client';
import { migrate } from './migrator';
import { seedDemo } from './seed';

async function main(): Promise<void> {
  const cmd = process.argv[2];
  const db = createDb({ max: 2 });
  try {
    if (cmd === 'migrate') {
      const applied = await migrate(db, { citus: process.env.CITUS_ENABLED === 'true', log: console.log });
      console.log(applied.length ? `Xong, ${applied.length} migration.` : 'Không có migration mới.');
    } else if (cmd === 'seed') {
      console.log(`Đã seed tenant demo ${await seedDemo(db)}`);
    } else {
      console.error('Dùng: cli.js migrate | seed');
      process.exitCode = 1;
    }
  } finally {
    await db.destroy();
  }
}

void main();
