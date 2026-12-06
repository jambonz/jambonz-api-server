const test = require('tape');
const {execFileSync} = require('child_process');
const ADMIN_TOKEN = '38700987-c7a4-4685-a5bb-af378f9734de';
const authAdmin = {bearer: ADMIN_TOKEN};
const { v4: uuid } = require('uuid');
const { createClient } = require('./http-client');
const request = createClient({
  baseUrl: 'http://127.0.0.1:3000/v1'
});
const {createServiceProvider, createAccount, createApplication} = require('./utils');

process.on('unhandledRejection', (reason, p) => {
  console.log('Unhandled Rejection at: Promise', p, 'reason:', reason);
});

const opts = (auth, body) => ({
  resolveWithFullResponse: true,
  simple: false,
  json: true,
  auth,
  ...(body && {body})
});

test('logger redacts credentials', (t) => {
  const script = `
    const logger = require('./lib/logger');
    logger.info({user: {password: 'cleartext-pw', hashed_password: 'the-hash'}}, 'a');
    logger.info({r: [{hashed_password: 'row-hash', email_activation_code: '123456'}]}, 'b');
    logger.info({payload: {api_key: 'vendor-key', token: 'bearer-token'}}, 'c');
  `;
  const out = execFileSync(process.execPath, ['-e', script], {
    cwd: `${__dirname}/..`,
    env: {...process.env, JAMBONES_LOGLEVEL: 'info'}
  }).toString();
  const leaked = ['cleartext-pw', 'the-hash', 'row-hash', '123456', 'vendor-key', 'bearer-token']
    .filter((s) => out.includes(s));
  t.deepEqual(leaked, [], 'no secret value reaches the log output');
  t.ok(out.includes('[REDACTED]'), 'secret fields are logged as [REDACTED]');
  t.end();
});

test('leak hardening', async(t) => {
  const app = require('../app');
  const savedRegion = process.env.AWS_REGION;
  try {
    let result;
    const sp = await createServiceProvider(request, 'leak-sp');
    const account_sid = await createAccount(request, sp, 'leak-acct');

    /* a duplicate insert does not reflect the raw driver message */
    await createApplication(request, account_sid, 'leak-app');
    result = await request.post('/Applications', opts(authAdmin, {
      name: 'leak-app',
      account_sid,
      call_hook: {url: 'http://example.com'},
      call_status_hook: {url: 'http://example.com'}
    }));
    t.equal(result.statusCode, 422, 'a duplicate application is a 422');
    t.ok(!/Duplicate entry|applications_idx_name|for key/.test(JSON.stringify(result.body)),
      'the 422 body does not name the table, index or value');

    /* call logs: the CloudWatch log group comes from a server allowlist, and
     * call_sid must be a uuid before it goes near a filter pattern */
    process.env.AWS_REGION = 'us-east-1';
    result = await request.get(
      `/Accounts/${account_sid}/RecentCalls/${uuid()}/logs?logGroupName=/aws/rds/cluster/x/audit`,
      opts(authAdmin));
    t.ok(result.statusCode === 400 && result.body.msg === 'invalid logGroupName',
      'a log group that is not allow-listed is refused');
    result = await request.get(
      `/Accounts/${account_sid}/RecentCalls/${encodeURIComponent('x") || ($.level = "*')}/logs`,
      opts(authAdmin));
    t.ok(result.statusCode === 400 && result.body.msg === 'call_sid must be a uuid',
      'a call_sid that is not a uuid is refused');

    t.end();
  }
  catch (err) {
    console.error(err);
    t.end(err);
  }
  finally {
    if (savedRegion === undefined) delete process.env.AWS_REGION;
    else process.env.AWS_REGION = savedRegion;
  }
});
