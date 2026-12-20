const router = require('express').Router();
const LcrCarrierSetEntry = require('../../models/lcr-carrier-set-entry');
const LcrRoute = require('../../models/lcr-route');
const Lcr = require('../../models/lcr');
const decorate = require('./decorate');
const {DbErrorBadRequest, DbErrorForbidden} = require('../../utils/errors');
const sysError = require('../error');
const {assertCarrierUsable} = require('./carrier-guard');

const validateAdd = async(req) => {
  const {lookupCarrierBySid} = req.app.locals;
  if (!req.body.lcr_route_sid) {
    throw new DbErrorBadRequest('missing lcr_route_sid');
  }
  await validateLcrRouteAccess(req, req.body.lcr_route_sid);
  // check voip_carrier_sid is exist
  if (!req.body.voip_carrier_sid) {
    throw new DbErrorBadRequest('missing voip_carrier_sid');
  }
  const carrier = await lookupCarrierBySid(req.body.voip_carrier_sid);
  if (!carrier) {
    throw new DbErrorBadRequest('unknown voip_carrier_sid');
  }
  await assertCarrierUsable(req, carrier);
};

const validateUpdate = async(req, sid) => {
  const {lookupCarrierBySid} = req.app.locals;
  await validateRetrieveOrDelete(req, sid);
  if (req.body.lcr_route_sid) {
    await validateLcrRouteAccess(req, req.body.lcr_route_sid);
  }

  // check voip_carrier_sid is exist
  if (req.body.voip_carrier_sid) {
    const carrier = await lookupCarrierBySid(req.body.voip_carrier_sid);
    if (!carrier) {
      throw new DbErrorBadRequest('unknown voip_carrier_sid');
    }
    await assertCarrierUsable(req, carrier);
  }
};

const validateRetrieveOrDelete = async(req, sid) => {
  // Get the entry
  const entries = await LcrCarrierSetEntry.retrieve(sid);
  if (!entries || entries.length === 0) {
    throw new DbErrorBadRequest('not found');
  }
  await validateLcrRouteAccess(req, entries[0].lcr_route_sid);
};

/* the caller must own the LCR that the lcr_route belongs to */
const validateLcrRouteAccess = async(req, lcr_route_sid) => {
  const routes = await LcrRoute.retrieve(lcr_route_sid);
  if (routes.length === 0) {
    throw new DbErrorBadRequest('invalid lcr_route_sid');
  }
  const route = routes[0];

  // Get the LCR and check ownership
  const lcrs = await Lcr.retrieve(route.lcr_sid);
  if (lcrs.length === 0) {
    throw new DbErrorBadRequest('invalid lcr_sid');
  }
  const lcr = lcrs[0];

  if (req.user.hasAdminAuth) return;

  if (req.user.hasAccountAuth) {
    if (!lcr.account_sid || lcr.account_sid !== req.user.account_sid) {
      throw new DbErrorForbidden('insufficient privileges');
    }
  }

  if (req.user.hasServiceProviderAuth) {
    if (!lcr.service_provider_sid || lcr.service_provider_sid !== req.user.service_provider_sid) {
      throw new DbErrorForbidden('insufficient privileges');
    }
  }
};

const preconditions = {
  add: validateAdd,
  update: validateUpdate,
  retrieve: validateRetrieveOrDelete,
  delete: validateRetrieveOrDelete,
};

decorate(router, LcrCarrierSetEntry, ['add', 'retrieve', 'update', 'delete'], preconditions);

router.get('/', async(req, res) => {
  const logger = req.app.locals.logger;
  const lcr_route_sid = req.query.lcr_route_sid;
  try {
    if (!lcr_route_sid) throw new DbErrorBadRequest('missing lcr_route_sid');
    await validateLcrRouteAccess(req, lcr_route_sid);
    const results = await LcrCarrierSetEntry.retrieveAllByLcrRouteSid(lcr_route_sid);
    res.status(200).json(results);
  } catch (err) {
    sysError(logger, res, err);
  }
});


module.exports = router;
