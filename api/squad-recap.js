// Runs Tuesday 02:00 UTC (Monday 8 pm Central), before the US weekly reset (see vercel.json).
// Posts the squad's weekly recap to Discord.
import { handleSchedule } from '@vercel/schedules';
import { ensureSchema } from '../lib/core.js';
import { sendRecap } from '../lib/squad.js';

export const POST = handleSchedule(async (metadata) => {
  await ensureSchema();
  const r = await sendRecap();
  console.log(`squad recap ${metadata.executionId}:`, JSON.stringify(r));
});
