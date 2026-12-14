// Runs every hour on Vercel's scheduler (see vercel.json). Private: no public URL.
// Refreshes every squad character and pings Discord when someone times a new best key.
import { handleSchedule } from '@vercel/schedules';
import { ensureSchema } from '../lib/core.js';
import { refreshSquad } from '../lib/squad.js';

export const POST = handleSchedule(async (metadata) => {
  await ensureSchema();
  const r = await refreshSquad();
  console.log(`squad refresh ${metadata.executionId}:`, JSON.stringify(r));
});
