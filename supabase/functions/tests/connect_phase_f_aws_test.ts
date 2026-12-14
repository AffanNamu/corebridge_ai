// ARO Connect phase F: AWS by assumed role. ARO keeps no AWS key of the user's; it assumes a role in their account
// that trusts ARO only with their own External ID, signs each request with SigV4, and the role's policy decides.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { signV4, serviceOf } from '../_shared/connect/official/sigv4.ts';
import { at, items, parseXml } from '../_shared/connect/official/xml.ts';
import { AWS_HOST, awsExternalId, awsPolicies } from '../_shared/connect/official/aws.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { events, scriptedModel, verify } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const ARO_ID = 'AKIAAROEXAMPLE0000001';
const ARO_SECRET = 'aroSecretExampleKey0000000000000000000000';
const base = { ARO_SECRETS_KEY: KEY, SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>;
const withAws = { ...base, ARO_AWS_ACCESS_KEY_ID: ARO_ID, ARO_AWS_SECRET_ACCESS_KEY: ARO_SECRET, ARO_AWS_ACCOUNT_ID: '111122223333' } as Record<string, string>;
const resolveDns = (_host: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'AAAA' ? [] : ['93.184.216.34']);
const ROLE = 'arn:aws:iam::444455556666:role/aro-ai';

Deno.test('SigV4 matches AWS\'s own test vector (get-vanilla)', async () => {
  const headers = await signV4(
    { method: 'GET', url: 'https://example.amazonaws.com/', headers: {} },
    { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY' },
    { service: 'service', region: 'us-east-1' }, new Date('2015-08-30T12:36:00Z'),
  );
  assertEquals(headers.Authorization,
    'AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
  assertEquals(headers['x-amz-date'], '20150830T123600Z');
  assertEquals(serviceOf('ec2.eu-west-1.amazonaws.com'), { service: 'ec2', region: 'eu-west-1' });
  assertEquals(serviceOf('sts.amazonaws.com'), { service: 'sts', region: 'us-east-1' });
  assertEquals(serviceOf('evil.com'), null);
  for (const h of ['sts.amazonaws.com', 's3.amazonaws.com', 'ec2.us-west-2.amazonaws.com', 'lambda.ap-south-1.amazonaws.com', 'ce.us-east-1.amazonaws.com']) assert(AWS_HOST.test(h), h);
  for (const h of ['iam.amazonaws.com', 'ec2.amazonaws.com.evil.com', 'bucket.s3.amazonaws.com']) assertFalse(AWS_HOST.test(h), h);
});

Deno.test('XML: lists, nesting, entities; no DTDs', () => {
  const x = parseXml('<?xml version="1.0"?><R xmlns="x"><set><item><id>a</id></item><item><id>b &amp; c</id></item></set><one><item><id>z</id></item></one><e/></R>');
  assertEquals(items(at(x, 'R', 'set'), 'item').map((i) => at(i, 'id')), ['a', 'b & c']);
  assertEquals(items(at(x, 'R', 'one'), 'item').map((i) => at(i, 'id')), ['z']);
  assertEquals(at(x, 'R', 'e'), '');
  let threw = false;
  try {
    parseXml('<!DOCTYPE x [<!ENTITY a "b">]><x>&a;</x>');
  } catch {
    threw = true;
  }
  assert(threw);
});

Deno.test('External ID: one per ARO user, stable; the trust policy only works with it', async () => {
  const env = (n: string) => base[n];
  const a = await awsExternalId(env, 'u1');
  assertEquals(a, await awsExternalId(env, 'u1'));
  assert(a !== await awsExternalId(env, 'u2'));
  assert(/^aro-[0-9a-f]{32}$/.test(a));
  const p = awsPolicies('arn:aws:iam::111122223333:root', a);
  assertEquals(p.trust_policy.Statement[0].Condition.StringEquals['sts:ExternalId'], a);
  assertFalse(JSON.stringify(p.read_policy).includes('Start'), 'the starter policy only reads');
});

/** A small AWS: STS checks ARO's key and the External ID; the other services check the role's session. */
function fakeAws(externalId: () => string) {
  const seen: { host: string; action: string; auth: string; token: string | null; body: string }[] = [];
  const handler = (async (input: any, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    const body = req.method === 'GET' ? '' : await req.text();
    const form = new URLSearchParams(body);
    const action = url.searchParams.get('Action') ?? form.get('Action') ?? req.headers.get('x-amz-target') ?? url.pathname;
    const auth = req.headers.get('authorization') ?? '';
    seen.push({ host: url.host, action, auth, token: req.headers.get('x-amz-security-token'), body });
    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=')) return new Response('<ErrorResponse><Error><Message>unsigned</Message></Error></ErrorResponse>', { status: 403 });
    if (url.host === 'sts.amazonaws.com' && action === 'AssumeRole') {
      if (!auth.includes(`Credential=${ARO_ID}/`)) return new Response('no', { status: 403 });
      if (form.get('ExternalId') !== externalId() || form.get('RoleArn') !== ROLE) {
        return new Response('<ErrorResponse><Error><Code>AccessDenied</Code><Message>not authorized to perform sts:AssumeRole</Message></Error></ErrorResponse>', { status: 403 });
      }
      return new Response(`<AssumeRoleResponse><AssumeRoleResult><Credentials><AccessKeyId>ASIAROLE</AccessKeyId><SecretAccessKey>roleSecret</SecretAccessKey><SessionToken>sess-token</SessionToken><Expiration>2099-01-01T00:00:00Z</Expiration></Credentials></AssumeRoleResult></AssumeRoleResponse>`, { headers: { 'content-type': 'text/xml' } });
    }
    if (!auth.includes('Credential=ASIAROLE/') || req.headers.get('x-amz-security-token') !== 'sess-token') return new Response('<Response><Errors><Error><Code>AuthFailure</Code></Error></Errors></Response>', { status: 401 });
    if (url.host === 'sts.amazonaws.com' && action === 'GetCallerIdentity') {
      return new Response(`<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:sts::444455556666:assumed-role/aro-ai/aro-ai</Arn><Account>444455556666</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`, { headers: { 'content-type': 'text/xml' } });
    }
    if (url.host === 'ec2.eu-west-1.amazonaws.com' && action === 'DescribeInstances') {
      return new Response(`<DescribeInstancesResponse><reservationSet><item><instancesSet><item><instanceId>i-0123456789abcdef0</instanceId><instanceType>g5.xlarge</instanceType><instanceState><name>stopped</name></instanceState><tagSet><item><key>Name</key><value>trainer</value></item></tagSet></item></instancesSet></item></reservationSet></DescribeInstancesResponse>`, { headers: { 'content-type': 'text/xml' } });
    }
    if (url.host === 'ce.us-east-1.amazonaws.com') {
      return Response.json({ ResultsByTime: [{ TimePeriod: { Start: '2026-11-14', End: '2026-12-14' }, Groups: [{ Keys: ['Amazon EC2'], Metrics: { UnblendedCost: { Amount: '12.3456' } } }, { Keys: ['Tiny'], Metrics: { UnblendedCost: { Amount: '0.0001' } } }] }] });
    }
    return new Response('<Error/>', { status: 404 });
  }) as typeof fetch;
  return { seen, handler };
}

function connectCall(db: TestDb, body: Record<string, unknown>, envMap: Record<string, string>, fetchImpl: typeof fetch = () => Promise.reject(new Error('no network'))) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', body: JSON.stringify(body) });
  return connect(req, { verify, db, env: (n: string) => envMap[n], fetchImpl, resolveDns }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

function studioCall(db: TestDb, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, world: typeof fetch) {
  const all = ((input: any, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.includes('.amazonaws.com') ? world(input, init) : Promise.resolve(Response.json(model.handler(JSON.parse(String(init!.body)))));
  }) as typeof fetch;
  return studio(new Request('http://localhost/aro-studio', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', ...body }),
  }), { verify, env: (n: string) => withAws[n], db, storage: null, fetchImpl: all, resolveDns }).then(events);
}

Deno.test('connect AWS by role: setup, the External ID check, signed calls, prices for costs and starts', pg, async () => {
  const db = await testDb();
  const extId = await awsExternalId((n) => base[n], 'u1');
  const aws = fakeAws(() => extId);

  // Not set up: no principal.
  assertEquals((await connectCall(db, { action: 'aws_setup' }, base)).status, 503);
  const setup = await connectCall(db, { action: 'aws_setup' }, withAws);
  assertEquals(setup.status, 200);
  assertEquals([setup.external_id, setup.principal], [extId, 'arn:aws:iam::111122223333:root']);
  assertEquals(setup.trust_policy.Statement[0].Principal.AWS, 'arn:aws:iam::111122223333:root');
  assertEquals(setup.steps.length, 3);

  const source = { kind: 'official', provider: 'aws' };
  const imp = await connectCall(db, { action: 'api_import', source }, withAws);
  assertEquals([imp.way, imp.title, imp.auth], ['official', 'AWS', []]);
  const cls = Object.fromEntries(imp.ops.map((o: any) => [o.op, o.cls]));
  assertEquals(cls, { whoami: 'read', get_costs: 'financial', list_instances: 'read', start_instances: 'financial', stop_instances: 'write', list_buckets: 'read', list_functions: 'read' });
  const ops = imp.ops.map((o: any) => ({ op: o.op, def_hash: o.def_hash, enabled: true, cls: o.cls }));

  // A bad ARN, a role that doesn't trust ARO with this External ID, and no principal: nothing is saved.
  assertEquals((await connectCall(db, { action: 'api_add', name: 'AWS', source, aws: { role_arn: 'nope', region: 'eu-west-1' }, ops }, withAws, aws.handler)).status, 400);
  const wrong = await connectCall(db, { action: 'api_add', name: 'AWS', source, aws: { role_arn: 'arn:aws:iam::444455556666:role/other', region: 'eu-west-1' }, ops }, withAws, aws.handler);
  assertEquals(wrong.status, 400);
  assertStringIncludes(wrong.error, 'trust policy and External ID');
  assertEquals((await connectCall(db, { action: 'api_add', name: 'AWS', source, aws: { role_arn: ROLE, region: 'eu-west-1' }, ops }, base, aws.handler)).status, 503);
  assertEquals((await connectCall(db, { action: 'list', kind: 'api' }, withAws)).apis, []);

  const added = await connectCall(db, { action: 'api_add', name: 'AWS', source, aws: { role_arn: ROLE, region: 'eu-west-1' }, ops }, withAws, aws.handler);
  assertEquals(added.status, 200, JSON.stringify(added));
  assertEquals(added.connection.host, 'sts.amazonaws.com');
  const stored = JSON.stringify(await db.sql('select * from aro_connections, aro_connectors'));
  assertFalse(stored.includes(ARO_SECRET) || stored.includes('roleSecret') || stored.includes('sess-token'), 'no AWS secret is stored');

  // Workspace: reads run at once with the role's session; Cost Explorer ($0.01) and starting an instance ask first.
  await connectCall(db, { action: 'spend_set', daily_usd: 1 }, withAws);
  const model = scriptedModel([
    { calls: [{ name: 'mcp_aws_whoami', args: {} }, { name: 'mcp_aws_list_instances', args: {} }] },
    { calls: [{ name: 'mcp_aws_start_instances', args: { instance_ids: ['i-0123456789abcdef0'] } }] },
    { text: 'Not started.' },
  ]);
  aws.seen.length = 0;
  let out = await studioCall(db, { message: 'What is on my AWS?' }, model, aws.handler);
  const results = out.filter((e) => e.type === 'tool_result').map((e) => e.output).join('\n');
  assertStringIncludes(results, 'assumed-role/aro-ai');
  assertStringIncludes(results, '"id":"i-0123456789abcdef0","type":"g5.xlarge","state":"stopped"');
  assertStringIncludes(results, '"name":"trainer"');
  assert(aws.seen.filter((s) => s.action !== 'AssumeRole').every((s) => s.token === 'sess-token' && s.auth.includes('Credential=ASIAROLE/')), 'calls are signed with the role');
  const describe = aws.seen.find((s) => s.action === 'DescribeInstances')!;
  assertEquals(describe.host, 'ec2.eu-west-1.amazonaws.com', 'the connection\'s region');
  assertStringIncludes(describe.auth, '/eu-west-1/ec2/aws4_request');
  const confirm = out.find((e) => e.type === 'confirm');
  assertEquals(confirm.cls, 'financial');
  assertStringIncludes(confirm.cost[0], "ARO can't tell what this costs");
  assertStringIncludes(confirm.cost[1], "won't run a call it can't price");
  out = await studioCall(db, { continue: true, state: out.find((e) => e.type === 'state').state, confirm: { id: confirm.id, approve: true } }, model, aws.handler);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, "Not run: ARO can't tell what this costs");
  assertFalse(aws.seen.some((s) => s.action === 'StartInstances'), 'nothing was started');

  // Costs: $0.01, within the cap.
  const model2 = scriptedModel([{ calls: [{ name: 'mcp_aws_get_costs', args: { days: 30 } }] }, { text: 'EC2 cost $12.35.' }]);
  out = await studioCall(db, { message: 'What did AWS cost this month?' }, model2, aws.handler);
  const c2 = out.find((e) => e.type === 'confirm');
  assertStringIncludes(c2.cost[0], 'Cost: about $0.01 (AWS charges $0.01 per Cost Explorer request).');
  out = await studioCall(db, { continue: true, state: out.find((e) => e.type === 'state').state, confirm: { id: c2.id, approve: true } }, model2, aws.handler);
  const costs = out.find((e) => e.type === 'tool_result').output;
  assertStringIncludes(costs, '"service":"Amazon EC2","usd":12.3456');
  assertFalse(costs.includes('Tiny'), 'amounts under half a cent are left out');
  assertEquals((await connectCall(db, { action: 'spend_get' }, withAws)).spent_today, 0.01);
  await db.pg.close();
});
