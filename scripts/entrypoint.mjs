// scripts/entrypoint.mjs
import { execFileSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

if (process.env.ENABLE_DEMO_SEED === 'true') {
  const maxRetries = 10;
  for (let i = 1; i <= maxRetries; i++) {
    try {
      execFileSync(process.execPath, ['scripts/seed-demo.mjs'], { stdio: 'inherit' });
      break;
    } catch (err) {
      if (i === maxRetries) throw err;
      console.log(`Database belum siap, mencoba ulang (${i}/${maxRetries})...`);
      await delay(3000);
    }
  }
}

// Jalankan aplikasi utama (ganti sesuai nama file entry server-mu)
await import('../server.js');