const assert = require('node:assert');
const {describe, it, before, after} = require('node:test');
const {checkHostname, checkUrl, checkHostOrUrl, sipUriHost, isBlockedAddress} = require('../lib/utils/egress-guard');

describe('egress guard', () => {
  before(() => { process.env.JAMBONES_BLOCK_PRIVATE_EGRESS = '1'; });
  after(() => { delete process.env.JAMBONES_BLOCK_PRIVATE_EGRESS; });

  it('blocks loopback, private, link-local, CGNAT and metadata literals', () => {
    for (const a of ['127.0.0.1', '127.8.8.8', '10.0.0.1', '172.16.5.5', '172.31.255.1', '192.168.1.1',
      '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '::1', '::',
      'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:10.1.2.3']) {
      assert.ok(isBlockedAddress(a), `${a} should be blocked`);
    }
  });
  it('allows public literals', () => {
    for (const a of ['8.8.8.8', '1.1.1.1', '34.227.38.89', '2606:4700:4700::1111']) {
      assert.ok(!isBlockedAddress(a), `${a} should be allowed`);
    }
  });
  it('refuses local and metadata hostnames without a lookup', async() => {
    for (const h of ['localhost', 'LOCALHOST', 'foo.localhost', 'metadata.google.internal', 'ip-10-0-0-1.ec2.internal', 'printer.local']) {
      assert.ok(await checkHostname(h), `${h} should be refused`);
    }
  });
  it('refuses IP literals in URLs, bracketed v6 included', async() => {
    assert.ok(await checkUrl('http://127.0.0.1:3000/hook'));
    assert.ok(await checkUrl('http://169.254.169.254/latest/meta-data/'));
    assert.ok(await checkUrl('http://[::1]:8080/'));
    assert.ok(await checkUrl('http://[::ffff:10.0.0.5]/'));
    assert.strictEqual(await checkUrl('http://8.8.8.8/hook'), false);
  });
  it('resolves names and judges every address', async() => {
    /* a name that resolves to loopback everywhere */
    assert.ok(await checkHostname('localhost.'.replace('.', '')));
    assert.ok(await checkHostname('no-such-host.invalid'), 'unresolvable names are refused');
  });
  it('is a no-op unless enabled', async() => {
    delete process.env.JAMBONES_BLOCK_PRIVATE_EGRESS;
    assert.strictEqual(await checkHostname('127.0.0.1'), false);
    assert.strictEqual(await checkUrl('http://localhost/'), false);
    process.env.JAMBONES_BLOCK_PRIVATE_EGRESS = '1';
  });
  it('extracts the host from a SIP URI', () => {
    assert.strictEqual(sipUriHost('sip:probe@10.0.0.5:5060;transport=tcp'), '10.0.0.5');
    assert.strictEqual(sipUriHost('sip:10.0.0.5'), '10.0.0.5');
    assert.strictEqual(sipUriHost('sips:alice@example.com'), 'example.com');
    assert.strictEqual(sipUriHost('sip:alice@[::1]:5060'), '[::1]');
    assert.strictEqual(sipUriHost('tel:+15083084809'), null);
  });
});

describe('egress guard: host-or-url form (speech vendor addresses)', () => {
  before(() => { process.env.JAMBONES_BLOCK_PRIVATE_EGRESS = '1'; });
  after(() => { delete process.env.JAMBONES_BLOCK_PRIVATE_EGRESS; });

  it('refuses private destinations however they are written', async() => {
    for (const v of [
      'localhost', '127.0.0.1', '127.0.0.1:8443', '10.0.0.5', '10.0.0.5:50051',
      '169.254.169.254', '[::1]', '[::1]:443',
      'ws://127.0.0.1:3000/stt', 'wss://localhost/tts', 'http://169.254.169.254/latest/meta-data/',
      'grpc://10.0.0.5:50051'
    ]) {
      assert.ok(await checkHostOrUrl(v), `${v} should be refused`);
    }
  });

  it('allows public destinations in every form a vendor uses', async() => {
    for (const v of [
      'api.deepgram.com', 'api.deepgram.com:443', 'wss://api.deepgram.com/v1/listen',
      'https://example.com/tts', '8.8.8.8', '8.8.8.8:50051'
    ]) {
      assert.strictEqual(await checkHostOrUrl(v), false, `${v} should be allowed`);
    }
  });

  it('is a no-op when the guard is disabled, so self-hosted jambonz is unaffected', async() => {
    delete process.env.JAMBONES_BLOCK_PRIVATE_EGRESS;
    for (const v of ['10.0.0.5:50051', 'localhost', 'ws://127.0.0.1:3000/stt']) {
      assert.strictEqual(await checkHostOrUrl(v), false, `${v} should be allowed when disabled`);
    }
    process.env.JAMBONES_BLOCK_PRIVATE_EGRESS = '1';
  });

  it('ignores empty values rather than refusing them', async() => {
    for (const v of ['', '   ', null, undefined]) {
      assert.strictEqual(await checkHostOrUrl(v), false);
    }
  });
});
