// AWS as an official connector (docs/ARO_CONNECT.md, phase F), by assumed role: the user creates a role in their own
// account that trusts ARO's AWS principal, only with the External ID ARO shows them (unique per ARO user, so nobody
// else's ARO account can use their role), and gives ARO the role's ARN. ARO keeps no AWS keys of the user's: for each
// request it asks STS for 15-minute credentials of that role, and the role's policy decides what ARO can do. The
// starter policy ARO suggests only reads.
//
// ARO's own principal comes from Supabase secrets ARO_AWS_ACCESS_KEY_ID and ARO_AWS_SECRET_ACCESS_KEY (and
// ARO_AWS_ACCOUNT_ID or ARO_AWS_PRINCIPAL_ARN for the trust policy). Without them AWS can't be connected.

import type { JsonSchema } from '../../schema.ts';
import { McpAuthError, McpError, type McpServerConfig } from '../../mcp.ts';
import { readLimited } from '../api_spec.ts';
import { cleanText } from '../firewall.ts';
import { guardedFetch, type NetDeps } from '../net.ts';
import { type OfficialOp, type OfficialProvider } from './provider.ts';
import { type AwsKeys, serviceOf, signV4 } from './sigv4.ts';
import { at, items, parseXml, text, type XmlValue } from './xml.ts';

type Env = (name: string) => string | undefined;

const STS = 'https://sts.amazonaws.com/';
const REGION: JsonSchema = { type: 'string', pattern: '^[a-z]{2}(-[a-z]+)+-\\d$', description: 'AWS region, e.g. eu-west-1. Default: the one you connected with.' };
const INSTANCE_IDS: JsonSchema = { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string', pattern: '^i-[0-9a-f]{8,17}$' } };
const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });
export const ROLE_ARN = /^arn:aws(-[a-z]+)*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;
export const AWS_REGION = /^[a-z]{2}(-[a-z]+)+-\d$/;

/** ARO's own AWS principal, or null when it isn't set up. */
export function aroAwsKeys(env: Env): (AwsKeys & { account?: string; principal?: string }) | null {
  const id = env('ARO_AWS_ACCESS_KEY_ID');
  const secret = env('ARO_AWS_SECRET_ACCESS_KEY');
  if (!id || !secret) return null;
  return { accessKeyId: id, secretAccessKey: secret, account: env('ARO_AWS_ACCOUNT_ID'), principal: env('ARO_AWS_PRINCIPAL_ARN') };
}

/** The External ID for one ARO user: stable, unguessable without ARO's key, and different for every user. */
export async function awsExternalId(env: Env, user: string): Promise<string> {
  const secret = env('ARO_SECRETS_KEY');
  if (!secret) throw new Error('ARO_SECRETS_KEY is not set.');
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`aws-external-id:${user}`)));
  return `aro-${Array.from(mac.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** What the user pastes into AWS: the trust policy, a read-only starter policy, and an optional one for start/stop. */
export function awsPolicies(principal: string, externalId: string) {
  return {
    trust_policy: {
      Version: '2012-10-17',
      Statement: [{ Effect: 'Allow', Principal: { AWS: principal }, Action: 'sts:AssumeRole', Condition: { StringEquals: { 'sts:ExternalId': externalId } } }],
    },
    read_policy: {
      Version: '2012-10-17',
      Statement: [{
        Sid: 'AroReadOnly', Effect: 'Allow', Resource: '*',
        Action: ['ce:GetCostAndUsage', 'ec2:DescribeInstances', 's3:ListAllMyBuckets', 'lambda:ListFunctions'],
      }],
    },
    write_policy: {
      Version: '2012-10-17',
      Statement: [{ Sid: 'AroStartStop', Effect: 'Allow', Resource: '*', Action: ['ec2:StartInstances', 'ec2:StopInstances'] }],
    },
  };
}

/** The steps and policies for the AWS setup screen. */
export async function awsSetup(env: Env, user: string) {
  const keys = aroAwsKeys(env);
  if (!keys) return null;
  const principal = keys.principal ?? (keys.account ? `arn:aws:iam::${keys.account}:root` : null);
  if (!principal) return null;
  const externalId = await awsExternalId(env, user);
  return {
    external_id: externalId, principal, ...awsPolicies(principal, externalId),
    steps: [
      'In the AWS console, open IAM → Roles → Create role → Custom trust policy, and paste the trust policy.',
      'Attach a policy with the permissions ARO may use: start with the read-only policy. Add the start/stop policy only if you want ARO to start or stop EC2 instances (it always asks you first).',
      "Name the role (for example aro-ai) and create it. Copy its ARN and paste it here with the region you use most.",
    ],
  };
}

/** Role credentials, kept until shortly before they end. */
const roleCache = new Map<string, { keys: AwsKeys; until: number }>();

async function assumeRole(aws: NonNullable<McpServerConfig['aws']>, keys: AwsKeys, net: NetDeps, now: () => Date): Promise<AwsKeys> {
  const cacheKey = `${keys.accessKeyId}|${aws.roleArn}|${aws.externalId}`;
  const cached = roleCache.get(cacheKey);
  if (cached && cached.until > now().getTime()) return cached.keys;
  const form = new URLSearchParams({
    Action: 'AssumeRole', Version: '2011-06-15', RoleArn: aws.roleArn, RoleSessionName: 'aro-ai', ExternalId: aws.externalId, DurationSeconds: '900',
  }).toString();
  const headers = await signV4({ method: 'POST', url: STS, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: form }, keys, { service: 'sts', region: 'us-east-1' }, now());
  const res = await guardedFetch(STS, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(15_000) }, net);
  const raw = await readLimited(res, 200_000, 'The answer');
  if (!res.ok) {
    let why = '';
    try {
      why = text(at(parseXml(raw), 'ErrorResponse', 'Error', 'Message')) ?? '';
    } catch { /* not XML */ }
    throw new McpAuthError(`AWS didn't let ARO use the role (${res.status}${why ? `: ${cleanText(why, 300)}` : ''}). Check the role's trust policy and External ID.`, res.status, null);
  }
  const c = at(parseXml(raw), 'AssumeRoleResponse', 'AssumeRoleResult', 'Credentials');
  const out = { accessKeyId: text(at(c, 'AccessKeyId')) ?? '', secretAccessKey: text(at(c, 'SecretAccessKey')) ?? '', sessionToken: text(at(c, 'SessionToken')) };
  if (!out.accessKeyId || !out.secretAccessKey) throw new McpError("AWS's answer had no credentials.");
  const ends = Date.parse(text(at(c, 'Expiration')) ?? '') || now().getTime() + 900_000;
  roleCache.set(cacheKey, { keys: out, until: ends - 60_000 });
  return out;
}

/** Checks a role can be used (when the user connects it): the caller ARO gets. */
export async function checkRole(env: Env, aws: NonNullable<McpServerConfig['aws']>, net: NetDeps, now: () => Date = () => new Date()): Promise<string> {
  const keys = aroAwsKeys(env);
  if (!keys) throw new McpError("ARO isn't set up for AWS yet.");
  roleCache.delete(`${keys.accessKeyId}|${aws.roleArn}|${aws.externalId}`);
  const role = await assumeRole(aws, keys, net, now);
  const form = 'Action=GetCallerIdentity&Version=2011-06-15';
  const headers = await signV4({ method: 'POST', url: STS, headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: form }, role, { service: 'sts', region: 'us-east-1' }, now());
  const res = await guardedFetch(STS, { method: 'POST', headers, body: form, signal: AbortSignal.timeout(15_000) }, net);
  const raw = await readLimited(res, 200_000, 'The answer');
  if (!res.ok) throw new McpError(`AWS answered ${res.status}.`);
  return text(at(parseXml(raw), 'GetCallerIdentityResponse', 'GetCallerIdentityResult', 'Arn')) ?? '';
}

const regionOf = (a: Record<string, any>, config?: McpServerConfig) => a.region ?? config?.aws?.region ?? 'us-east-1';
const day = (d: Date) => d.toISOString().slice(0, 10);
const list = (v: XmlValue | undefined) => items(v, 'item');

function instances(x: XmlValue) {
  const out: Record<string, unknown>[] = [];
  for (const r of list(at(x, 'DescribeInstancesResponse', 'reservationSet'))) {
    for (const i of list(at(r, 'instancesSet'))) {
      const name = list(at(i, 'tagSet')).find((t) => text(at(t, 'key')) === 'Name');
      out.push({
        id: text(at(i, 'instanceId')), type: text(at(i, 'instanceType')), state: text(at(i, 'instanceState', 'name')),
        launched: text(at(i, 'launchTime')), zone: text(at(i, 'placement', 'availabilityZone')), ...(name ? { name: text(at(name, 'value')) } : {}),
      });
    }
  }
  return { instances: out };
}

const stateChanges = (x: XmlValue, root: string) => ({
  changes: list(at(x, root, 'instancesSet')).map((i) => ({ id: text(at(i, 'instanceId')), from: text(at(i, 'previousState', 'name')), to: text(at(i, 'currentState', 'name')) })),
});

/** The ops need the connection's region; set per client by makeAwsOps. */
function makeOps(config?: McpServerConfig): OfficialOp[] {
  return [
    {
      id: 'whoami', method: 'POST', path: 'sts:GetCallerIdentity', summary: 'Which AWS account and role', description: 'Shows the AWS account and the role ARO uses.',
      cls: 'read', reason: 'Reads who ARO is.', input: obj({}),
      request: () => ({ method: 'POST', url: STS, form: { Action: 'GetCallerIdentity', Version: '2011-06-15' } }),
      shape: (x) => at(x, 'GetCallerIdentityResponse', 'GetCallerIdentityResult'),
    },
    {
      id: 'get_costs', method: 'POST', path: 'ce:GetCostAndUsage', summary: 'Costs per service',
      description: 'Reads what the account spent per AWS service over the last days (Cost Explorer). AWS charges $0.01 for each such request.',
      cls: 'financial', reason: 'AWS charges $0.01 per Cost Explorer request.',
      input: obj({ days: { type: 'integer', minimum: 1, maximum: 90 }, granularity: { type: 'string', enum: ['DAILY', 'MONTHLY'] } }),
      request: (a, ctx) => {
        const end = ctx.now();
        const start = new Date(end.getTime() - (a.days ?? 30) * 86_400_000);
        return {
          method: 'POST', url: 'https://ce.us-east-1.amazonaws.com/',
          headers: { 'Content-Type': 'application/x-amz-json-1.1', 'X-Amz-Target': 'AWSInsightsIndexService.GetCostAndUsage' },
          body: { TimePeriod: { Start: day(start), End: day(end) }, Granularity: a.granularity ?? 'MONTHLY', Metrics: ['UnblendedCost'], GroupBy: [{ Type: 'DIMENSION', Key: 'SERVICE' }] },
        };
      },
      quote: () => Promise.resolve({ usd: 0.01, label: 'AWS charges $0.01 per Cost Explorer request' }),
      shape: (x) => ({
        periods: (x?.ResultsByTime ?? []).map((r: any) => ({
          start: r?.TimePeriod?.Start, end: r?.TimePeriod?.End,
          services: (r?.Groups ?? []).map((g: any) => ({ service: g?.Keys?.[0], usd: Number(g?.Metrics?.UnblendedCost?.Amount ?? 0) }))
            .filter((g: any) => g.usd >= 0.005).sort((a: any, b: any) => b.usd - a.usd).slice(0, 25),
        })),
      }),
    },
    {
      id: 'list_instances', method: 'GET', path: 'ec2:DescribeInstances', summary: 'List EC2 instances', description: 'Lists EC2 instances in a region with their type and state.',
      cls: 'read', reason: 'Lists instances.', input: obj({ region: REGION }),
      request: (a) => ({ method: 'GET', url: `https://ec2.${regionOf(a, config)}.amazonaws.com/?Action=DescribeInstances&Version=2016-11-15&MaxResults=100` }),
      shape: (x) => instances(x),
    },
    {
      id: 'start_instances', method: 'GET', path: 'ec2:StartInstances', summary: 'Start EC2 instances',
      description: 'Starts stopped EC2 instances. AWS bills them while they run, by instance type and region.', cls: 'financial', reason: 'Running instances cost money.',
      input: obj({ instance_ids: INSTANCE_IDS, region: REGION }, ['instance_ids']),
      request: (a) => ({ method: 'GET', url: `https://ec2.${regionOf(a, config)}.amazonaws.com/?Action=StartInstances&Version=2016-11-15&${a.instance_ids.map((id: string, i: number) => `InstanceId.${i + 1}=${id}`).join('&')}` }),
      quote: () => Promise.resolve({ usd: null, label: 'AWS bills running instances by type and region, which ARO does not read.' }),
      shape: (x) => stateChanges(x, 'StartInstancesResponse'),
    },
    {
      id: 'stop_instances', method: 'GET', path: 'ec2:StopInstances', summary: 'Stop EC2 instances', description: 'Stops running EC2 instances (their disks stay billed).',
      cls: 'write', reason: 'Changes instances.', input: obj({ instance_ids: INSTANCE_IDS, region: REGION }, ['instance_ids']),
      request: (a) => ({ method: 'GET', url: `https://ec2.${regionOf(a, config)}.amazonaws.com/?Action=StopInstances&Version=2016-11-15&${a.instance_ids.map((id: string, i: number) => `InstanceId.${i + 1}=${id}`).join('&')}` }),
      shape: (x) => stateChanges(x, 'StopInstancesResponse'),
    },
    {
      id: 'list_buckets', method: 'GET', path: 's3:ListAllMyBuckets', summary: 'List S3 buckets', description: 'Lists the S3 buckets in the account.',
      cls: 'read', reason: 'Lists buckets.', input: obj({}), request: () => ({ method: 'GET', url: 'https://s3.amazonaws.com/' }),
      shape: (x) => ({
        buckets: items(at(x, 'ListAllMyBucketsResult', 'Buckets'), 'Bucket').map((b) => ({ name: text(at(b, 'Name')), created: text(at(b, 'CreationDate')) })),
      }),
    },
    {
      id: 'list_functions', method: 'GET', path: 'lambda:ListFunctions', summary: 'List Lambda functions', description: 'Lists Lambda functions in a region.',
      cls: 'read', reason: 'Lists functions.', input: obj({ region: REGION }),
      request: (a) => ({ method: 'GET', url: `https://lambda.${regionOf(a, config)}.amazonaws.com/2015-03-31/functions/?MaxItems=50` }),
      shape: (x) => ({
        functions: (x?.Functions ?? []).map((f: any) => ({ name: f?.FunctionName, runtime: f?.Runtime, memory: f?.MemorySize, modified: f?.LastModified })),
      }),
    },
  ];
}

export const AWS_HOST = /^(sts|s3|ce\.us-east-1|ec2\.[a-z]{2}(-[a-z]+)+-\d|lambda\.[a-z]{2}(-[a-z]+)+-\d)\.amazonaws\.com$/;

export const AWS: OfficialProvider = {
  id: 'aws',
  title: 'AWS',
  description: 'Costs, EC2, S3 and Lambda through a role you create in your own account. ARO keeps no AWS keys of yours; the role decides what it can do.',
  base: 'https://sts.amazonaws.com',
  hosts: (h) => AWS_HOST.test(h),
  auth: 'aws_role',
  keyHelp: 'Create a role in your AWS account that trusts ARO with your External ID, then paste its ARN.',
  ops: makeOps(),
  opsFor: (config) => makeOps(config),
  async sign(req, config, net, env, now) {
    const keys = env ? aroAwsKeys(env) : null;
    if (!keys) throw new McpError("ARO isn't set up for AWS yet, so AWS calls can't be made.");
    if (!config.aws) throw new McpError('This AWS connection has no role. Connect AWS again.');
    const role = await assumeRole(config.aws, keys, net, now);
    const scope = serviceOf(new URL(req.url).hostname);
    if (!scope) throw new McpError('That request would leave AWS.');
    return await signV4(req, role, scope, now(), { payloadHeader: scope.service === 's3' });
  },
  parse(raw) {
    try {
      return parseXml(raw);
    } catch {
      return raw;
    }
  },
};
