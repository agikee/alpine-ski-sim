import { publishedFiles } from './published-files.mjs';
import { createServer } from 'node:http';
import { feedbackMiddleware } from './feedback-api.mjs';
import { openConfiguredFeedbackStore } from './feedback-store.mjs';
import { scheduleFeedbackMaintenance } from './forecast-schedule.mjs';

const db = await openConfiguredFeedbackStore();
const handler = feedbackMiddleware(() => db);
const publications = publishedFiles();
const server = createServer((req, res) => publications(req, res, () => handler(req, res, () => {
  res.writeHead(404);
  res.end();
})));
server.listen(Number(process.env.ALPINE_FEEDBACK_PORT || 5190), process.env.ALPINE_FEEDBACK_HOST || '127.0.0.1');
server.on('close', scheduleFeedbackMaintenance());
server.on('close', () => { void Promise.resolve(db.close()).catch(console.error); });
