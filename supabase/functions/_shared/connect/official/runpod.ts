// RunPod as an official connector (docs/ARO_CONNECT.md, phase F), on RunPod's REST API v2 (https://api.runpod.io) and
// the serverless job API (https://api.runpod.ai). Reads: balance, billing, pods, endpoints, volumes, GPU prices, job
// status. Everything that starts paid compute is financial and priced from RunPod's own price list first:
//   - a pod is created or started only with a time limit (hours), and RunPod stops it at that time (stopAt);
//   - a serverless endpoint's always-on workers are priced per day;
//   - a job is priced at most for its time limit on one worker;
//   - a network volume is priced per month (counted against the daily cap as a day's share).
// Deleting is destructive; stopping a pod or cancelling a job is a write (it ends spending).

import type { JsonSchema } from '../../schema.ts';
import type { Quote } from '../spend.ts';
import { usd } from '../spend.ts';
import { money, type OfficialCtx, type OfficialOp, type OfficialProvider, pick } from './provider.ts';

const API = 'https://api.runpod.io';
const JOBS = 'https://api.runpod.ai';

const ID: JsonSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{1,64}$' };
const NAME: JsonSchema = { type: 'string', minLength: 1, maxLength: 100 };
const HOURS: JsonSchema = { type: 'number', minimum: 0.25, maximum: 72, description: 'How long it may run. RunPod stops it after this time.' };
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });
const enc = encodeURIComponent;

interface Gpu {
  id: string;
  name: string;
  pool: string | null;
  memory?: number;
  price?: { secure?: number; community?: number; serverless?: number };
}

async function gpus(ctx: OfficialCtx): Promise<Gpu[]> {
  const out = await ctx.fetch(`${API}/v2/catalog/gpus`);
  return Array.isArray(out?.gpus) ? out.gpus : [];
}

/** A GPU type by its id ("NVIDIA GeForce RTX 4090") or short name ("RTX 4090"). */
function findGpu(list: Gpu[], want: string): Gpu | undefined {
  const w = want.trim().toLowerCase();
  return list.find((g) => g.id.toLowerCase() === w) ?? list.find((g) => g.name?.toLowerCase() === w);
}

/** The highest serverless rate among an endpoint's pools (what a worker can cost). */
function poolPrice(list: Gpu[], pools: string[]): { rate: number; name: string } | null {
  let best: { rate: number; name: string } | null = null;
  for (const g of list) {
    const rate = g.price?.serverless;
    if (!g.pool || !pools.includes(g.pool) || typeof rate !== 'number') continue;
    if (!best || rate > best.rate) best = { rate, name: g.pool };
  }
  return best;
}

const stopAt = (ctx: OfficialCtx, hours: number) => new Date(ctx.now().getTime() + hours * 3_600_000).toISOString().replace(/\.\d{3}Z$/, 'Z');

const POD_FIELDS = ['id', 'name', 'status', 'cost', 'gpu', 'cpu', 'image', 'cloud', 'dataCenterId', 'stopAt', 'actions', 'createdAt', 'startedAt'];
const ENDPOINT_FIELDS = ['id', 'name', 'type', 'gpu', 'cpu', 'workers', 'scaling', 'timeout', 'requestUrls', 'createdAt'];
const VOLUME_FIELDS = ['id', 'name', 'size', 'dataCenterId', 'type'];

const ops: OfficialOp[] = [
  // ------------------------------------------------------------------ reads
  {
    id: 'get_balance', method: 'GET', path: '/v2/billing/balance', summary: 'Account balance',
    description: "Reads the RunPod account's balance and billing mode.", cls: 'read', reason: 'Reads the balance.',
    input: obj({}), request: () => ({ method: 'GET', url: `${API}/v2/billing/balance` }),
  },
  {
    id: 'get_billing', method: 'GET', path: '/v2/billing', summary: 'Spending per day',
    description: 'Reads what the account spent per day over the last days, in total or for pods, serverless or network volumes.',
    cls: 'read', reason: 'Reads billing records.',
    input: obj({ days: { type: 'integer', minimum: 1, maximum: 31 }, kind: { type: 'string', enum: ['all', 'pods', 'serverless', 'network-volumes'] } }),
    request: (a) => ({ method: 'GET', url: `${API}/v2/billing${a.kind && a.kind !== 'all' ? `/${a.kind}` : ''}?bucketSize=day&lastN=${a.days ?? 7}` }),
  },
  {
    id: 'list_pods', method: 'GET', path: '/v2/pods', summary: 'List pods', description: 'Lists the pods with their status, GPU, price per hour and stop time.',
    cls: 'read', reason: 'Lists pods.', input: obj({}), request: () => ({ method: 'GET', url: `${API}/v2/pods` }),
    shape: (a) => ({ pods: (a?.pods ?? []).map((p: any) => pick(p, POD_FIELDS)) }),
  },
  {
    id: 'get_pod', method: 'GET', path: '/v2/pods/{pod_id}', summary: 'Get a pod', description: 'Reads one pod: status, GPU, price per hour, stop time, ports.',
    cls: 'read', reason: 'Reads a pod.', input: obj({ pod_id: ID }, ['pod_id']),
    request: (a) => ({ method: 'GET', url: `${API}/v2/pods/${enc(a.pod_id)}` }),
    shape: (p) => pick(p, [...POD_FIELDS, 'ports', 'mounts', 'env']),
  },
  {
    id: 'list_endpoints', method: 'GET', path: '/v2/serverless', summary: 'List serverless endpoints', description: 'Lists the serverless endpoints with their GPUs and workers.',
    cls: 'read', reason: 'Lists endpoints.', input: obj({}), request: () => ({ method: 'GET', url: `${API}/v2/serverless` }),
    shape: (a) => ({ endpoints: (a?.endpoints ?? []).map((e: any) => pick(e, ENDPOINT_FIELDS)) }),
  },
  {
    id: 'get_endpoint', method: 'GET', path: '/v2/serverless/{endpoint_id}', summary: 'Get a serverless endpoint', description: 'Reads one serverless endpoint.',
    cls: 'read', reason: 'Reads an endpoint.', input: obj({ endpoint_id: ID }, ['endpoint_id']),
    request: (a) => ({ method: 'GET', url: `${API}/v2/serverless/${enc(a.endpoint_id)}` }),
    shape: (e) => pick(e, ENDPOINT_FIELDS),
  },
  {
    id: 'list_network_volumes', method: 'GET', path: '/v2/network-volumes', summary: 'List network volumes', description: 'Lists the network volumes with size and data center.',
    cls: 'read', reason: 'Lists volumes.', input: obj({}), request: () => ({ method: 'GET', url: `${API}/v2/network-volumes` }),
    shape: (a) => ({ networkVolumes: (a?.networkVolumes ?? []).map((v: any) => pick(v, VOLUME_FIELDS)) }),
  },
  {
    id: 'gpu_prices', method: 'GET', path: '/v2/catalog/gpus', summary: 'GPU types and prices',
    description: 'Lists GPU types with memory and price per hour per GPU (secure cloud, community cloud, serverless), optionally with availability for pods or serverless.',
    cls: 'read', reason: 'Reads the price list.', input: obj({ availability_for: { type: 'string', enum: ['POD', 'SERVERLESS'] } }),
    request: (a) => ({ method: 'GET', url: `${API}/v2/catalog/gpus${a.availability_for ? `?include=AVAILABILITY&product=${a.availability_for}` : ''}` }),
    shape: (a) => ({ usd_per_hour_per_gpu: (a?.gpus ?? []).map((g: any) => pick(g, ['id', 'name', 'memory', 'pool', 'price', 'availability'])) }),
  },
  {
    id: 'job_status', method: 'GET', path: '/v2/{endpoint_id}/status/{job_id}', summary: 'Job status', description: "Reads a serverless job's status and output.",
    cls: 'read', reason: 'Reads a job.', input: obj({ endpoint_id: ID, job_id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,100}$' } }, ['endpoint_id', 'job_id']),
    request: (a) => ({ method: 'GET', url: `${JOBS}/v2/${enc(a.endpoint_id)}/status/${enc(a.job_id)}` }),
  },

  // ------------------------------------------------------------------ cost money
  {
    id: 'create_pod', method: 'POST', path: '/v2/pods', summary: 'Create a GPU pod (with a time limit)',
    description: 'Creates a GPU pod from a container image or a template. It needs a time limit in hours: RunPod stops the pod at that time. Disk and volume storage are billed on top.',
    cls: 'financial', reason: 'Starts paid GPU time.',
    input: obj({
      name: NAME, gpu_type: { type: 'string', minLength: 2, maxLength: 80, description: 'GPU type id or name, e.g. "RTX 4090".' },
      gpu_count: { type: 'integer', minimum: 1, maximum: 8 }, hours: HOURS,
      image: { type: 'string', minLength: 1, maxLength: 300 }, template_id: { type: 'string', minLength: 1, maxLength: 64 },
      cloud: { type: 'string', enum: ['SECURE', 'COMMUNITY'] }, disk_gb: { type: 'integer', minimum: 5, maximum: 500 },
      network_volume_id: ID, volume_path: { type: 'string', pattern: '^/[A-Za-z0-9_./-]{0,100}$' },
      ports: { type: 'array', maxItems: 10, items: { type: 'string', pattern: '^[0-9]{1,5}/(http|tcp|udp)$' } },
      env: { type: 'object', description: 'Environment variables (name → text).' },
    }, ['name', 'gpu_type', 'hours']),
    request: async (a, ctx) => {
      if (!a.image === !a.template_id) throw new Error('Give either an image or a template_id.');
      for (const [k, v] of Object.entries(a.env ?? {})) {
        if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) || typeof v !== 'string' || v.length > 2000) throw new Error(`env.${k.slice(0, 64)} isn't a usable variable.`);
      }
      const gpu = findGpu(await gpus(ctx), a.gpu_type);
      if (!gpu) throw new Error(`RunPod has no GPU type "${a.gpu_type}". Read gpu_prices for the list.`);
      return {
        method: 'POST', url: `${API}/v2/pods`, create: true,
        body: {
          name: a.name, ...(a.image ? { image: a.image } : { templateId: a.template_id }), gpu: { id: gpu.id, count: a.gpu_count ?? 1 },
          cloud: a.cloud ?? 'SECURE', ...(a.disk_gb ? { disk: a.disk_gb } : {}), ...(a.ports ? { ports: a.ports } : {}), ...(a.env ? { env: a.env } : {}),
          ...(a.network_volume_id ? { mounts: { network: [{ volumeId: a.network_volume_id, path: a.volume_path ?? '/workspace' }] } } : {}),
          stopAt: stopAt(ctx, a.hours),
        },
      };
    },
    quote: async (a, ctx) => {
      const gpu = findGpu(await gpus(ctx), a.gpu_type);
      const cloud = (a.cloud ?? 'SECURE') === 'SECURE' ? 'secure' : 'community';
      const rate = gpu?.price?.[cloud];
      if (!gpu || typeof rate !== 'number') return { usd: null, label: `No ${cloud} cloud price for "${a.gpu_type}".` };
      const count = a.gpu_count ?? 1;
      return { usd: money(rate * count * a.hours), label: `${gpu.name} × ${count} on ${cloud} cloud at ${usd(rate * count)}/h for ${a.hours} h, then RunPod stops it; disk billed on top` };
    },
    shape: (p) => pick(p, POD_FIELDS),
  },
  {
    id: 'start_pod', method: 'POST', path: '/v2/pods/{pod_id}/action', summary: 'Start a stopped pod (with a time limit)',
    description: 'Starts a stopped pod for a number of hours; RunPod stops it again at that time.', cls: 'financial', reason: 'Starts paid GPU time.',
    input: obj({ pod_id: ID, hours: HOURS }, ['pod_id', 'hours']),
    request: (a, ctx) => ({ method: 'POST', url: `${API}/v2/pods/${enc(a.pod_id)}/action`, body: { action: 'start', stopAt: stopAt(ctx, a.hours) } }),
    quote: async (a, ctx) => {
      const pod = await ctx.fetch(`${API}/v2/pods/${enc(a.pod_id)}`);
      const rate = typeof pod?.cost === 'number' ? pod.cost : null;
      if (rate === null) return { usd: null, label: "RunPod didn't give this pod's price." };
      return { usd: money(rate * a.hours), label: `${pod.name ?? a.pod_id} at ${usd(rate)}/h for ${a.hours} h, then RunPod stops it` };
    },
  },
  {
    id: 'create_endpoint', method: 'POST', path: '/v2/serverless', summary: 'Create a serverless endpoint',
    description: 'Creates a queue-based serverless endpoint. Workers scale from min to max; always-on workers (min above 0) cost money all day, others only while they run jobs.',
    cls: 'financial', reason: 'Can start paid workers.',
    input: obj({
      name: NAME, gpu_type: { type: 'string', minLength: 2, maxLength: 80 }, gpu_count: { type: 'integer', minimum: 1, maximum: 8 },
      image: { type: 'string', minLength: 1, maxLength: 300 }, template_id: { type: 'string', minLength: 1, maxLength: 64 },
      workers_min: { type: 'integer', minimum: 0, maximum: 10 }, workers_max: { type: 'integer', minimum: 1, maximum: 20 },
      idle_timeout_s: { type: 'integer', minimum: 1, maximum: 3600 }, job_timeout_s: { type: 'integer', minimum: 10, maximum: 86_400 },
      network_volume_id: ID,
    }, ['name', 'gpu_type']),
    request: async (a, ctx) => {
      if (!a.image === !a.template_id) throw new Error('Give either an image or a template_id.');
      const gpu = findGpu(await gpus(ctx), a.gpu_type);
      if (!gpu?.pool) throw new Error(`"${a.gpu_type}" isn't offered for serverless. Read gpu_prices for the list.`);
      const min = a.workers_min ?? 0;
      return {
        method: 'POST', url: `${API}/v2/serverless`, create: true,
        body: {
          name: a.name, type: 'QUEUE', ...(a.image ? { image: a.image } : { templateId: a.template_id }),
          gpu: { pools: [gpu.pool], count: a.gpu_count ?? 1 },
          workers: { min, max: Math.max(a.workers_max ?? 1, min, 1), idleTimeout: a.idle_timeout_s ?? 5 },
          scaling: { type: 'QUEUE_DELAY', queueDelay: 4 },
          ...(a.job_timeout_s ? { timeout: a.job_timeout_s * 1000 } : {}),
          ...(a.network_volume_id ? { networkVolumes: [a.network_volume_id] } : {}),
        },
      };
    },
    quote: async (a, ctx) => {
      const gpu = findGpu(await gpus(ctx), a.gpu_type);
      const rate = gpu?.price?.serverless;
      if (!gpu || typeof rate !== 'number') return { usd: null, label: `No serverless price for "${a.gpu_type}".` };
      const count = a.gpu_count ?? 1;
      const min = a.workers_min ?? 0;
      const max = Math.max(a.workers_max ?? 1, min, 1);
      const per = rate * count;
      if (!min) return { usd: 0, label: `no always-on workers; each running worker costs ${usd(per)}/h, up to ${max} at once` };
      return { usd: money(per * min * 24), label: `${min} always-on worker${min === 1 ? '' : 's'} × ${usd(per)}/h for a day; more while jobs run, up to ${max}` };
    },
    shape: (e) => pick(e, ENDPOINT_FIELDS),
  },
  {
    id: 'set_endpoint_workers', method: 'PATCH', path: '/v2/serverless/{endpoint_id}', summary: "Change an endpoint's workers",
    description: 'Sets the minimum (always-on) and maximum workers of a serverless endpoint.', cls: 'financial', reason: 'Always-on workers cost money.',
    input: obj({ endpoint_id: ID, workers_min: { type: 'integer', minimum: 0, maximum: 10 }, workers_max: { type: 'integer', minimum: 1, maximum: 20 } }, ['endpoint_id']),
    request: (a) => {
      if (a.workers_min === undefined && a.workers_max === undefined) throw new Error('Give workers_min or workers_max.');
      if (a.workers_min !== undefined && a.workers_max !== undefined && a.workers_max < a.workers_min) throw new Error('workers_max must be at least workers_min.');
      return {
        method: 'PATCH', url: `${API}/v2/serverless/${enc(a.endpoint_id)}`,
        body: { workers: { ...(a.workers_min !== undefined ? { min: a.workers_min } : {}), ...(a.workers_max !== undefined ? { max: a.workers_max } : {}) } },
      };
    },
    quote: async (a, ctx) => {
      if (a.workers_min === undefined) return { usd: 0, label: 'no change to always-on workers' };
      const ep = await ctx.fetch(`${API}/v2/serverless/${enc(a.endpoint_id)}`);
      const before = Number(ep?.workers?.min ?? 0);
      const more = a.workers_min - before;
      if (more <= 0) return { usd: 0, label: `always-on workers ${before} → ${a.workers_min}` };
      const p = poolPrice(await gpus(ctx), Array.isArray(ep?.gpu?.pools) ? ep.gpu.pools : []);
      if (!p) return { usd: null, label: "RunPod didn't give this endpoint's GPU price." };
      const per = p.rate * Number(ep?.gpu?.count ?? 1);
      return { usd: money(per * more * 24), label: `${more} more always-on worker${more === 1 ? '' : 's'} × ${usd(per)}/h for a day` };
    },
  },
  {
    id: 'run_job', method: 'POST', path: '/v2/{endpoint_id}/run', summary: 'Run a serverless job',
    description: "Sends a job to a serverless endpoint with a time limit; read job_status for the result. The input is the endpoint's own JSON input.",
    cls: 'financial', reason: 'Uses paid worker time.', loose: true,
    input: obj({ endpoint_id: ID, input: { type: 'object' }, max_seconds: { type: 'integer', minimum: 5, maximum: 3600 } }, ['endpoint_id', 'input']),
    request: (a) => ({
      method: 'POST', url: `${JOBS}/v2/${enc(a.endpoint_id)}/run`, create: true,
      body: { input: a.input, policy: { executionTimeout: (a.max_seconds ?? 300) * 1000 } },
    }),
    quote: async (a, ctx) => {
      const ep = await ctx.fetch(`${API}/v2/serverless/${enc(a.endpoint_id)}`);
      const p = poolPrice(await gpus(ctx), Array.isArray(ep?.gpu?.pools) ? ep.gpu.pools : []);
      if (!p) return { usd: null, label: "RunPod didn't give this endpoint's GPU price." };
      const secs = a.max_seconds ?? 300;
      const per = p.rate * Number(ep?.gpu?.count ?? 1);
      return { usd: money((per / 3600) * secs), label: `at most ${secs} s of one worker at ${usd(per)}/h; start-up time is billed too` };
    },
  },
  {
    id: 'create_network_volume', method: 'POST', path: '/v2/network-volumes', summary: 'Create a network volume',
    description: 'Creates a network volume in a data center. It is billed every month until it is deleted.',
    cls: 'financial', reason: 'Monthly storage charge.',
    input: obj({
      name: NAME, size_gb: { type: 'integer', minimum: 10, maximum: 4000 }, data_center: { type: 'string', pattern: '^[A-Z0-9-]{2,20}$' },
      type: { type: 'string', enum: ['STANDARD', 'HIGH_PERFORMANCE'] },
    }, ['name', 'size_gb', 'data_center']),
    request: (a) => ({
      method: 'POST', url: `${API}/v2/network-volumes`, create: true,
      body: { name: a.name, size: a.size_gb, dataCenter: a.data_center, ...(a.type ? { type: a.type } : {}) },
    }),
    quote: async (a, ctx): Promise<Quote> => {
      const out = await ctx.fetch(`${API}/v2/catalog/datacenters`);
      const dc = (Array.isArray(out?.dataCenters) ? out.dataCenters : []).find((d: any) => d?.id === a.data_center);
      const rate = a.type === 'HIGH_PERFORMANCE' ? dc?.networkVolumePrice?.highPerformancePerGbMonth : dc?.networkVolumePrice?.standardPerGbMonth;
      if (typeof rate !== 'number') return { usd: null, label: `No volume price for ${a.data_center}.` };
      const month = rate * a.size_gb;
      return { usd: money(month / 30), label: `${a.size_gb} GB × ${usd(rate)}/GB-month = ${usd(month)} a month until deleted; a day's share counts today` };
    },
    shape: (v) => pick(v, VOLUME_FIELDS),
  },

  // ------------------------------------------------------------------ end spending
  {
    id: 'stop_pod', method: 'POST', path: '/v2/pods/{pod_id}/action', summary: 'Stop a pod', description: 'Stops a running pod (GPU billing stops; its volume disk stays billed).',
    cls: 'write', reason: 'Changes a pod.', input: obj({ pod_id: ID }, ['pod_id']),
    request: (a) => ({ method: 'POST', url: `${API}/v2/pods/${enc(a.pod_id)}/action`, body: { action: 'stop' } }),
  },
  {
    id: 'cancel_job', method: 'POST', path: '/v2/{endpoint_id}/cancel/{job_id}', summary: 'Cancel a job', description: 'Cancels a queued or running serverless job.',
    cls: 'write', reason: 'Changes a job.', input: obj({ endpoint_id: ID, job_id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,100}$' } }, ['endpoint_id', 'job_id']),
    request: (a) => ({ method: 'POST', url: `${JOBS}/v2/${enc(a.endpoint_id)}/cancel/${enc(a.job_id)}` }),
  },
  {
    id: 'delete_pod', method: 'DELETE', path: '/v2/pods/{pod_id}', summary: 'Delete a pod', description: "Deletes a pod and its container disk. This can't be undone.",
    cls: 'destructive', reason: 'Deletes a pod.', input: obj({ pod_id: ID }, ['pod_id']),
    request: (a) => ({ method: 'DELETE', url: `${API}/v2/pods/${enc(a.pod_id)}` }),
  },
  {
    id: 'delete_endpoint', method: 'DELETE', path: '/v2/serverless/{endpoint_id}', summary: 'Delete a serverless endpoint', description: "Deletes a serverless endpoint. This can't be undone.",
    cls: 'destructive', reason: 'Deletes an endpoint.', input: obj({ endpoint_id: ID }, ['endpoint_id']),
    request: (a) => ({ method: 'DELETE', url: `${API}/v2/serverless/${enc(a.endpoint_id)}` }),
  },
  {
    id: 'delete_network_volume', method: 'DELETE', path: '/v2/network-volumes/{volume_id}', summary: 'Delete a network volume',
    description: "Deletes a network volume and everything on it. This can't be undone.", cls: 'destructive', reason: 'Deletes stored data.',
    input: obj({ volume_id: ID }, ['volume_id']), request: (a) => ({ method: 'DELETE', url: `${API}/v2/network-volumes/${enc(a.volume_id)}` }),
  },
];

export const RUNPOD: OfficialProvider = {
  id: 'runpod',
  title: 'RunPod',
  description: 'GPU pods, serverless endpoints, jobs, volumes and billing. Anything that costs money shows its price first and asks you.',
  base: API,
  hosts: (h) => h === 'api.runpod.io' || h === 'api.runpod.ai',
  auth: 'bearer',
  keyHelp: 'Create an API key in the RunPod console under Settings → API Keys. A read-only key is enough to look; creating pods or endpoints needs read and write.',
  ops,
};
