const test = require('tape');
const ADMIN_TOKEN = '38700987-c7a4-4685-a5bb-af378f9734de';
const authAdmin = {bearer: ADMIN_TOKEN};
const { createClient } = require('./http-client');
const request = createClient({
  baseUrl: 'http://127.0.0.1:3000/v1'
});
const {createLcrRoute, createVoipCarrier} = require('./utils');

const opts = (auth, extra = {}) => ({auth, json: true, resolveWithFullResponse: true, simple: false, ...extra});

/* an object in a query string or JSON body must never expand into `col` = 'value' SQL */
test('object expansion tests', async(t) => {
  require('../app');
  let result;
  try {
    const lcrRoute = await createLcrRoute(request, 'object-expansion-lcr');
    const voip_carrier_sid = await createVoipCarrier(request, 'object-expansion-carrier');
    result = await request.post('/LcrCarrierSetEntries', opts(authAdmin, {
      body: {workload: 1, lcr_route_sid: lcrRoute.lcr_route_sid, voip_carrier_sid, priority: 1}
    }));
    const entrySid = result.body.sid;

    /* the request seen in the wild: it matched every carrier set entry in the system */
    result = await request.get('/LcrCarrierSetEntries?lcr_route_sid%5Bpriority%5D=0', opts(authAdmin));
    t.ok(result.statusCode !== 200 || (Array.isArray(result.body) && result.body.length === 0),
      'an object lcr_route_sid does not match every carrier set entry');

    /* the same trick on login selects the first user row without knowing its name */
    const password = 'abcde12345-';
    await request.post('/Users', opts(authAdmin, {body: {
      name: 'object-expansion-user', email: 'object-expansion@example.com', initial_password: password,
      is_active: true, force_change: false
    }}));
    result = await request.post('/login', opts(undefined, {body: {username: {name: 1}, password}}));
    t.ok(result.statusCode !== 200, 'an object username does not select a user');

    await request.delete(`/LcrCarrierSetEntries/${entrySid}`, opts(authAdmin));
    await request.delete(`/LcrRoutes/${lcrRoute.lcr_route_sid}`, opts(authAdmin));
    await request.delete(`/Lcrs/${lcrRoute.lcr_sid}`, opts(authAdmin));
    t.end();
  }
  catch (err) {
    console.error(err);
    t.end(err);
  }
});
