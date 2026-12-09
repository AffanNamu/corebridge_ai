// ARO 1.5 on a RunPod account without credit: skip it at once instead of waiting for a worker that never starts.

import { assertEquals } from 'jsr:@std/assert@1';
import { ARO_OFFLINE_MESSAGE, resetAroBalanceCache, withoutUnfundedRunpod } from '../_shared/gpu_status.ts';

const RUNPOD = { baseUrl: 'https://api.runpod.ai/v2/abc123/openai/v1', apiKey: 'rp-key', model: 'aro' };
const OTHER = { baseUrl: 'https://api.anthropic.com', apiKey: 'sk', model: 'claude' };
const env = (vars: Record<string, string> = {}) => (n: string) => vars[n];

function balance(amount: number | null, calls: string[] = []): typeof fetch {
  return (async (url: string) => {
    calls.push(String(url));
    if (amount === null) return new Response('no', { status: 403 });
    return Response.json({ balanceAmount: amount, billingMode: 'PREPAID' });
  }) as typeof fetch;
}

Deno.test('a RunPod endpoint is dropped when the balance is below zero, others stay', async () => {
  resetAroBalanceCache();
  const out = await withoutUnfundedRunpod([OTHER, RUNPOD], env(), balance(-0.003));
  assertEquals(out.endpoints, [OTHER]);
  assertEquals([out.dropped, out.balance], [1, -0.003]);
  assertEquals(ARO_OFFLINE_MESSAGE.includes('Nothing was charged'), true);
});

Deno.test('a funded or unreadable balance keeps ARO; non-RunPod endpoints are never checked', async () => {
  resetAroBalanceCache();
  assertEquals((await withoutUnfundedRunpod([RUNPOD], env(), balance(4.2))).endpoints, [RUNPOD]);
  resetAroBalanceCache();
  assertEquals((await withoutUnfundedRunpod([RUNPOD], env(), balance(null))).endpoints, [RUNPOD], 'unknown balance: keep it');
  const calls: string[] = [];
  resetAroBalanceCache();
  await withoutUnfundedRunpod([OTHER], env(), balance(-5, calls));
  assertEquals(calls, []);
});

Deno.test('the floor can be raised, and the balance is read once every two minutes', async () => {
  resetAroBalanceCache();
  const calls: string[] = [];
  let t = 0;
  const now = () => t;
  assertEquals((await withoutUnfundedRunpod([RUNPOD], env({ ARO_MODEL_MIN_BALANCE_USD: '1' }), balance(0.5, calls), now)).dropped, 1);
  t = 60_000;
  await withoutUnfundedRunpod([RUNPOD], env(), balance(0.5, calls), now);
  t = 200_000;
  await withoutUnfundedRunpod([RUNPOD], env(), balance(0.5, calls), now);
  assertEquals(calls.length, 2);
});
