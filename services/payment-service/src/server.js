import { startServer } from '@insure/common';
import { createApp } from './app.js';

startServer(createApp(), 'payment-service', Number(process.env.PORT || 8103));
