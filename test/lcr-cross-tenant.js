const test = require('tape');
const {v4: uuid} = require('uuid');
const {createServiceProvider, createAccount} = require('./utils');
const ADMIN_TOKEN = '38700987-c7a4-4685-a5bb-af378f9734de';
const authAdmin = {bearer: ADMIN_TOKEN};
const { createClient } = require('./http-client');
const request = createClient({
  baseUrl: 'http://127.0.0.1:3000/v1'
});

const opts = (auth, extra = {}) => ({auth, json: true, resolveWithFullResponse: true, simple: false, ...extra});
const post = async(path, auth, body) => request.post(path, opts(auth, {body}));
const put = async(path, auth, body) => request.put(path, opts(auth, {body}));

/* an account must not be able to read, change or redirect another account's
   least cost routing, even when it knows the other account's sids */
test('lcr cross-tenant tests', async(t) => {
  require('../app');
  let result;
  try {
    const spA = await createServiceProvider(request, 'lcr-xt-sp-a');
    const spB = await createServiceProvider(request, 'lcr-xt-sp-b');
    const accA = await createAccount(request, spA, 'lcr-xt-acc-a');
    const accB = await createAccount(request, spB, 'lcr-xt-acc-b');
    /* an ordinary account api key for account B */
    const token = uuid();
    result = await post('/ApiKeys', authAdmin, {account_sid: accB, token});
    const authB = {bearer: result.body.token || token};

    const carrier = async(name, owner) => (await post('/VoipCarriers', authAdmin, {name, ...owner})).body.sid;
    const carrierA = await carrier('lcr-xt-carrier-a', {account_sid: accA, service_provider_sid: spA});
    const carrierB = await carrier('lcr-xt-carrier-b', {account_sid: accB, service_provider_sid: spB});
    const sharedB = await carrier('lcr-xt-shared-b', {service_provider_sid: spB});

    /* the victim: account A's LCR with one route and one entry */
    const lcrA = (await post('/Lcrs', authAdmin, {name: 'lcr-xt-a', account_sid: accA})).body.sid;
    const routeA = (await post('/LcrRoutes', authAdmin, {lcr_sid: lcrA, regex: '1', priority: 1})).body.sid;
    const entryA = (await post('/LcrCarrierSetEntries', authAdmin,
      {lcr_route_sid: routeA, voip_carrier_sid: carrierA, priority: 1})).body.sid;
    t.ok(lcrA && routeA && entryA, 'created account A lcr, route and entry');

    /* account B works on its own LCR */
    result = await post('/Lcrs', authB, {name: 'lcr-xt-b'});
    t.ok(result.statusCode === 201, 'account B creates its own lcr');
    const lcrB = result.body.sid;
    result = await post('/LcrRoutes', authB, {lcr_sid: lcrB, regex: '44', priority: 1});
    t.ok(result.statusCode === 201, 'account B adds a route to its own lcr');
    const routeB = result.body.sid;
    result = await post('/LcrCarrierSetEntries', authB,
      {lcr_route_sid: routeB, voip_carrier_sid: carrierB, priority: 1});
    t.ok(result.statusCode === 201, 'account B adds an entry using its own carrier');
    const entryB = result.body.sid;
    result = await post('/LcrCarrierSetEntries', authB,
      {lcr_route_sid: routeB, voip_carrier_sid: sharedB, priority: 2});
    t.ok(result.statusCode === 201, 'account B adds an entry using a shared carrier of its service provider');
    const entryB2 = result.body.sid;
    result = await put(`/Lcrs/${lcrB}/Routes`, authB, [{
      lcr_route_sid: routeB, regex: '44', priority: 2,
      lcr_carrier_set_entries: [{lcr_carrier_set_entry_sid: entryB, voip_carrier_sid: carrierB, priority: 1}]
    }]);
    t.ok(result.statusCode === 204, 'account B batch-updates its own routes');

    /* LcrRoutes */
    result = await post('/LcrRoutes', authB, {lcr_sid: lcrA, regex: '2', priority: 2});
    t.ok(result.statusCode === 400, 'account B cannot add a route to account A lcr');
    result = await put(`/LcrRoutes/${routeA}`, authB, {priority: 5});
    t.ok(result.statusCode === 400, 'account B cannot update a route of account A');
    result = await put(`/LcrRoutes/${routeB}`, authB, {lcr_sid: lcrA});
    t.ok(result.statusCode === 400, 'account B cannot move its route into account A lcr');
    result = await request.delete(`/LcrRoutes/${routeA}`, opts(authB));
    t.ok(result.statusCode === 400, 'account B cannot delete a route of account A');
    result = await request.get(`/LcrCarrierSetEntries/${entryA}`, opts(authAdmin));
    t.ok(result.statusCode === 200 && result.body.voip_carrier_sid === carrierA,
      'the refused delete left account A entry in place');

    /* Lcrs/:sid/Routes */
    const newRoute = {regex: '3', priority: 3, lcr_carrier_set_entries: [{voip_carrier_sid: carrierB, priority: 1}]};
    result = await post(`/Lcrs/${lcrA}/Routes`, authB, [newRoute]);
    t.ok(result.statusCode === 400, 'account B cannot batch-add routes to account A lcr');
    result = await put(`/Lcrs/${lcrA}/Routes`, authB, [newRoute]);
    t.ok(result.statusCode === 400, 'account B cannot batch-update routes of account A lcr');
    result = await put(`/Lcrs/${lcrB}/Routes`, authB, [{
      lcr_route_sid: routeA, regex: '1', priority: 1,
      lcr_carrier_set_entries: [{lcr_carrier_set_entry_sid: entryA, voip_carrier_sid: carrierB, priority: 1}]
    }]);
    t.ok(result.statusCode === 400, 'account B cannot name a route of account A in a batch update of its own lcr');
    result = await put(`/Lcrs/${lcrB}/Routes`, authB, [{
      lcr_route_sid: routeB, regex: '44', priority: 2,
      lcr_carrier_set_entries: [{lcr_carrier_set_entry_sid: entryA, voip_carrier_sid: carrierB, priority: 1}]
    }]);
    t.ok(result.statusCode === 400, 'account B cannot name an entry of account A in a batch update of its own lcr');

    /* carriers */
    result = await post('/LcrCarrierSetEntries', authB,
      {lcr_route_sid: routeB, voip_carrier_sid: carrierA, priority: 3});
    t.ok(result.statusCode === 422, 'account B cannot add an entry using account A carrier');
    result = await put(`/LcrCarrierSetEntries/${entryB}`, authB, {voip_carrier_sid: carrierA});
    t.ok(result.statusCode === 422, 'account B cannot repoint its entry at account A carrier');
    result = await post(`/Lcrs/${lcrB}/Routes`, authB,
      [{regex: '5', priority: 5, lcr_carrier_set_entries: [{voip_carrier_sid: carrierA, priority: 1}]}]);
    t.ok(result.statusCode === 422, 'account B cannot batch-add a route using account A carrier');

    /* an lcr cannot be handed to another account or service provider */
    result = await put(`/Lcrs/${lcrB}`, authB, {name: 'lcr-xt-b', service_provider_sid: spA});
    t.ok(result.statusCode === 204, 'account B updates its own lcr');
    result = await request.get(`/Lcrs/${lcrB}`, opts(authAdmin));
    t.ok(result.body.account_sid === accB && !result.body.service_provider_sid,
      'the owner columns in the update were ignored');

    /* account A's routing is as it was */
    result = await request.get('/LcrRoutes', opts(authAdmin, {qs: {lcr_sid: lcrA}}));
    t.ok(result.body.length === 1 && result.body[0].priority === 1 &&
      result.body[0].lcr_carrier_set_entries.length === 1 &&
      result.body[0].lcr_carrier_set_entries[0].voip_carrier_sid === carrierA,
    'account A routes and entries are unchanged');

    for (const sid of [entryA, entryB, entryB2]) {
      await request.delete(`/LcrCarrierSetEntries/${sid}`, opts(authAdmin));
    }
    await request.delete(`/Lcrs/${lcrA}`, opts(authAdmin));
    await request.delete(`/Lcrs/${lcrB}`, opts(authAdmin));
    for (const sid of [carrierA, carrierB, sharedB]) await request.delete(`/VoipCarriers/${sid}`, opts(authAdmin));
    await request.delete(`/Accounts/${accA}`, opts(authAdmin));
    await request.delete(`/Accounts/${accB}`, opts(authAdmin));
    await request.delete(`/ServiceProviders/${spA}`, opts(authAdmin));
    await request.delete(`/ServiceProviders/${spB}`, opts(authAdmin));

    t.end();
  }
  catch (err) {
    console.error(err);
    t.end(err);
  }
});
