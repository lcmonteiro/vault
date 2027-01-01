import { start } from './ui.js';
start();
navigator.serviceWorker?.register('sw.js').catch(() => { /* works without, just not offline */ });
