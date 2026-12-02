import { startServer } from '@insure/common';
import { createApp } from './app.js';

startServer(createApp(), 'catalog-service', Number(process.env.PORT || 8102));
