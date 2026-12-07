import { log } from '@insure/common';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || '127.0.0.1';
createApp().listen(port, host, () => log('api-gateway', 'info', `listening on http://${host}:${port}`));
