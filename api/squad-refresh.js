// Runs every hour at :25 on Vercel's scheduler (see vercel.json). Private: no public URL.
// Refreshes every squad character and pings Discord when someone times a new best key.
// In the Tuesday 02:00 UTC hour (Monday ~8:25 pm Central, before the US reset) it also posts the weekly recap.
// (One function for both jobs keeps the site under the Hobby plan's 12-function limit.)
import { handleSchedule } from '@vercel/schedules';
import { ensureSchema } from '../lib/core.js';
import { refreshSquad, sendRecap } from '../lib/squad.js';

export const POST = handleSchedule(async (metadata) => {
  await ensureSchema();
  const r = await refreshSquad();
  console.log(`squad refresh ${metadata.executionId}:`, JSON.stringify(r));
  const now = new Date();
  if (now.getUTCDay() === 2 && now.getUTCHours() === 2) {
    const rc = await sendRecap();
    console.log(`squad recap ${metadata.executionId}:`, JSON.stringify(rc));
  }
});
