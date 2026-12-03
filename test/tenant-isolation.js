const test = require('tape');
const ADMIN_TOKEN = '38700987-c7a4-4685-a5bb-af378f9734de';
const authAdmin = {bearer: ADMIN_TOKEN};
const { v4: uuid } = require('uuid');
const { createClient } = require('./http-client');
const request = createClient({
  baseUrl: 'http://127.0.0.1:3000/v1'
});
const {createServiceProvider, createAccount} = require('./utils');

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

const makeKey = async(body) => {
  const r = await request.post('/ApiKeys', opts(authAdmin, body));
  return {bearer: r.body.token};
};

const makeCarrier = async(body) => {
  const r = await request.post('/VoipCarriers', opts(authAdmin, body));
  return r.body.sid;
};

test('tenant isolation', async(t) => {
  const app = require('../app');
  try {
    let result;

    /* two service providers; spA has two accounts, spB one */
    const spA = await createServiceProvider(request, 'iso-spA');
    const spB = await createServiceProvider(request, 'iso-spB');
    const accA = await createAccount(request, spA, 'iso-accA');
    const accA2 = await createAccount(request, spA, 'iso-accA2');
    const accB = await createAccount(request, spB, 'iso-accB');
    const authAccA = await makeKey({account_sid: accA});
    const authSpA = await makeKey({service_provider_sid: spA});

    const carrierAccA = await makeCarrier({name: 'iso-carrier-accA', service_provider_sid: spA, account_sid: accA});
    const carrierAccB = await makeCarrier({name: 'iso-carrier-accB', service_provider_sid: spB, account_sid: accB});
    const carrierSpA = await makeCarrier({name: 'iso-carrier-spA', service_provider_sid: spA});
    const carrierSpB = await makeCarrier({name: 'iso-carrier-spB', service_provider_sid: spB});

    /* resource sids are read from the path, never the query string. This needs a
     * portal (jwt) user: its token carries service_provider_sid, which is what
     * hasAccountPermissions' sibling-SP branch compares against */
    result = await request.post('/Users', opts(authAdmin, {
      name: 'iso-userA', email: 'iso-userA@example.com', is_active: true, force_change: false,
      initial_password: 'Iso-Passw0rd!', service_provider_sid: spA, account_sid: accA
    }));
    t.equal(result.statusCode, 201, 'created a portal user on accA');
    result = await request.post('/login', opts(undefined, {username: 'iso-userA', password: 'Iso-Passw0rd!'}));
    const authUserA = {bearer: result.body.token};
    result = await request.get(`/Accounts/${accA2}/Limits?x=ServiceProviders/${uuid()}`, opts(authUserA));
    t.equal(result.statusCode, 403,
      'an account cannot reach a sibling account by planting ServiceProviders/<sid> in the query string');
    result = await request.get(`/Accounts/${accA}/Limits?x=ServiceProviders/${uuid()}`, opts(authAccA));
    t.equal(result.statusCode, 200, 'an account can still read its own limits with a query string present');

    /* carrier writes stay in the caller's tenant */
    result = await request.put(`/Accounts/${accA}/VoipCarriers/${carrierAccB}`,
      opts(authAccA, {description: 'pwned'}));
    t.equal(result.statusCode, 422, 'an account cannot update another tenant\'s carrier via its own account path');
    result = await request.put(`/Accounts/${accA}/VoipCarriers/${carrierAccA}`,
      opts(authAccA, {description: 'mine'}));
    t.equal(result.statusCode, 204, 'an account can update its own carrier via its account path');

    result = await request.post(`/Accounts/${accA}/VoipCarriers`,
      opts(authAccA, {name: 'iso-smuggled', account_sid: accB}));
    t.equal(result.statusCode, 403, 'an account cannot create a carrier in another account via the body');

    result = await request.put(`/ServiceProviders/${spA}/VoipCarriers/${carrierSpB}`,
      opts(authSpA, {description: 'pwned'}));
    t.equal(result.statusCode, 403, 'an SP cannot update another SP\'s carrier via its own SP path');
    result = await request.put(`/VoipCarriers/${carrierSpB}`, opts(authSpA, {description: 'pwned'}));
    t.equal(result.statusCode, 403, 'an SP cannot update another SP\'s carrier via /VoipCarriers');
    result = await request.delete(`/VoipCarriers/${carrierAccB}`, opts(authSpA));
    t.equal(result.statusCode, 403, 'an SP cannot delete another SP\'s carrier');
    result = await request.put(`/VoipCarriers/${carrierSpA}`, opts(authSpA, {account_sid: accB}));
    t.equal(result.statusCode, 403, 'an SP cannot move its carrier into another SP\'s account');
    result = await request.put(`/VoipCarriers/${carrierSpA}`, opts(authSpA, {description: 'mine'}));
    t.equal(result.statusCode, 204, 'an SP can update its own carrier');

    result = await request.get(`/VoipCarriers/${carrierAccB}`, opts(authAdmin));
    t.ok(result.body.description !== 'pwned', 'the other tenant\'s carrier is unchanged');

    /* operator-only account fields and limits */
    result = await request.put(`/Accounts/${accA}`, opts(authAccA, {disable_cdrs: 1}));
    t.equal(result.statusCode, 403, 'an account cannot disable its own CDRs');
    result = await request.put(`/Accounts/${accA}`, opts(authAccA, {plan_type: 'paid'}));
    t.equal(result.statusCode, 403, 'an account cannot change its own plan');
    result = await request.put(`/Accounts/${accA}`, opts(authAccA, {DISABLE_CDRS: 1}));
    t.equal(result.statusCode, 400, 'an upper-case column name is refused');
    result = await request.put(`/Accounts/${accA}`, opts(authAccA, {name: 'iso-accA-renamed'}));
    t.equal(result.statusCode, 204, 'an account can still update its ordinary fields');
    result = await request.put(`/Accounts/${accA}`, opts(authAdmin, {disable_cdrs: 0}));
    t.equal(result.statusCode, 204, 'admin can still set operator-only account fields');

    result = await request.post(`/Accounts/${accA}/Limits`,
      opts(authAccA, {category: 'voice_call_session', quantity: 10000}));
    t.equal(result.statusCode, 403, 'an account cannot raise its own limits');
    result = await request.post(`/Accounts/${accA}/Limits`,
      opts(authAdmin, {category: 'voice_call_session', quantity: 5}));
    t.equal(result.statusCode, 201, 'admin can set an account limit');
    result = await request.delete(`/Accounts/${accA}/Limits`, opts(authAccA));
    t.equal(result.statusCode, 403, 'an account cannot remove its own limits');
    result = await request.get(`/Accounts/${accA}/Limits`, opts(authAccA));
    t.ok(result.statusCode === 200 && result.body.length === 1, 'an account can read its own limits');

    /* phone numbers: an account may only bring numbers in on its own carrier
     * or a shared trunk of its own SP */
    result = await request.post('/PhoneNumbers', opts(authAccA, {number: '15559870001'}));
    t.equal(result.statusCode, 400, 'an account must attach a number to a carrier');
    result = await request.post('/PhoneNumbers',
      opts(authAccA, {number: '15559870002', voip_carrier_sid: carrierSpB}));
    t.equal(result.statusCode, 400, 'an account cannot attach a number to another SP\'s shared trunk');
    result = await request.post('/PhoneNumbers',
      opts(authAccA, {number: '15559870003', voip_carrier_sid: carrierSpA}));
    t.equal(result.statusCode, 201, 'an account can attach a number to its own SP\'s shared trunk');
    result = await request.post('/PhoneNumbers',
      opts(authAccA, {number: '15559870004', voip_carrier_sid: carrierAccA}));
    t.equal(result.statusCode, 201, 'an account can attach a number to its own carrier');

    t.end();
  }
  catch (err) {
    console.error(err);
    t.end(err);
  }
});
