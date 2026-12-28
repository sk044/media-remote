import { createMediaRemoteServer } from './app.js';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);

const app = createMediaRemoteServer({ host, port });

app
  .start()
  .then((info) => {
    console.log(`\nMedia Remote server listening on ${info.host}:${info.port}`);
    console.log(`  Local: http://127.0.0.1:${info.port}`);
    if (info.host === '0.0.0.0' || info.host === '::') {
      for (const ip of info.lanIps) {
        console.log(`  LAN:   http://${ip}:${info.port}`);
      }
      console.log('  Note: LAN mode has no account login beyond the 6-character room pairing code.\n');
    } else {
      console.log('  Tip: Run with HOST=0.0.0.0 (or `npm run start:lan`) to allow phones on the same Wi-Fi.\n');
    }
  })
  .catch((err) => {
    console.error('Failed to start Media Remote server:', err);
    process.exit(1);
  });

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await app.stop();
    process.exit(0);
  });
}
