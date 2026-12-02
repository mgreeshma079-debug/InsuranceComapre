import { startServer } from '@insure/common';
import { createApp } from './app.js';

startServer(createApp(), 'user-service', Number(process.env.PORT || 8101));
