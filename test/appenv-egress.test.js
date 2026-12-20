const assert = require('node:assert');
const {describe, it, before, after, afterEach} = require('node:test');
const http = require('http');
const {fetchAppEnvSchema} = require('../lib/utils/appenv_utils');

/* GET /AppEnv and the application routes fetch a
 * caller-supplied URL. With JAMBONES_BLOCK_PRIVATE_EGRESS set the fetch must
 * not reach the platform's own network, directly or through a redirect. */
describe('app env schema fetch', () => {
  let server, port;
  const hits = [];
  const logged = [];
  const logger = {info: (...args) => logged.push(args)};
  const schema = {FOO: {type: 'string', description: 'foo'}};

  before(async() => {
    server = http.createServer((req, res) => {
      hits.push(req.method);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(schema));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    port = server.address().port;
  });
  after(() => server.close());
  afterEach(() => {
    delete process.env.JAMBONES_BLOCK_PRIVATE_EGRESS;
    hits.length = 0;
    logged.length = 0;
  });

  it('fetches a private address when the guard is off (self-hosted default)', async() => {
    assert.deepStrictEqual(await fetchAppEnvSchema(logger, `http://127.0.0.1:${port}/app`), schema);
    assert.deepStrictEqual(hits, ['OPTIONS']);
  });

  it('sends nothing to a private address when the guard is on, and logs why', async() => {
    process.env.JAMBONES_BLOCK_PRIVATE_EGRESS = '1';
    for (const url of [`http://127.0.0.1:${port}/app`, `ws://127.0.0.1:${port}/app`, `http://localhost:${port}/app`,
      'http://169.254.169.254/latest/meta-data/', 'wss://[::1]/app']) {
      assert.strictEqual(await fetchAppEnvSchema(logger, url), false, `${url} is refused`);
    }
    assert.deepStrictEqual(hits, [], 'no request left the process');
    assert.strictEqual(logged.length, 5);
    const [obj, msg] = logged[0];
    assert.strictEqual(msg, 'app env schema fetch refused');
    assert.strictEqual(obj.url, `http://127.0.0.1:${port}/app`);
    assert.match(obj.reason, /public address/);
  });

  it('does not follow redirects when the guard is on', async(t) => {
    const calls = [];
    t.mock.method(global, 'fetch', async(url, opts) => {
      calls.push(opts.redirect);
      return {ok: false, status: 302, statusText: 'Found'};
    });
    process.env.JAMBONES_BLOCK_PRIVATE_EGRESS = '1';
    assert.strictEqual(await fetchAppEnvSchema(logger, 'http://8.8.8.8/app'), false);
    delete process.env.JAMBONES_BLOCK_PRIVATE_EGRESS;
    await fetchAppEnvSchema(logger, 'http://8.8.8.8/app');
    assert.deepStrictEqual(calls, ['manual', 'follow']);
  });
});
