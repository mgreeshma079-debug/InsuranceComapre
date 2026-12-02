import { startServer } from '@insure/common';
import { createApp } from './app.js';

startServer(createApp(), 'notification-service', Number(process.env.PORT || 8104));
