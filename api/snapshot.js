// Runs every hour on Vercel's scheduler (see vercel.json). Private: no public URL.
import { handleSchedule } from '@vercel/schedules';
import { runSnapshot } from '../lib/core.js';

export const POST = handleSchedule(async (metadata) => {
  const r = await runSnapshot();
  console.log(`snapshot ${metadata.executionId}:`, JSON.stringify(r));
});
