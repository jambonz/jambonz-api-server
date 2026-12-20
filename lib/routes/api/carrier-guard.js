const Account = require('../../models/account');
const {DbErrorBadRequest, DbErrorForbidden, DbErrorUnprocessableRequest} = require('../../utils/errors');

const spOfAccount = async(account_sid) => {
  const [account] = await Account.retrieve(account_sid) || [];
  return account ? account.service_provider_sid : null;
};

const callerSpSid = async(req) => req.user.service_provider_sid ||
  (req.user.account_sid ? spOfAccount(req.user.account_sid) : null);

/* a non-admin may only touch a carrier in its own service provider (SP scope)
 * or its own account (account scope) */
const assertCarrierOwned = async(req, carrier) => {
  if (req.user.hasAdminAuth) return;
  if (!carrier) throw new DbErrorForbidden('insufficient privileges');
  if (req.user.hasAccountAuth) {
    if (carrier.account_sid !== req.user.account_sid) {
      throw new DbErrorUnprocessableRequest('carrier belongs to a different user');
    }
    return;
  }
  const sp = carrier.service_provider_sid ||
    (carrier.account_sid ? await spOfAccount(carrier.account_sid) : null);
  if (sp !== req.user.service_provider_sid) throw new DbErrorForbidden('insufficient privileges');
};

/* may the caller route its own calls over this carrier: one it owns, or for an
 * account a shared trunk its service provider offers to every account */
const assertCarrierUsable = async(req, carrier) => {
  if (req.user.hasAccountAuth && carrier && !carrier.account_sid) {
    if (carrier.service_provider_sid !== await spOfAccount(req.user.account_sid)) {
      throw new DbErrorUnprocessableRequest('carrier belongs to a different user');
    }
    return;
  }
  return assertCarrierOwned(req, carrier);
};

/* MySQL matches column names case-insensitively and accepts `voip_carriers.x`,
 * so a key like ACCOUNT_SID would slip past the exact-name checks below */
const assertCanonicalKeys = (body) => {
  const bad = Object.keys(body).filter((k) => !/^[a-z0-9_]+$/.test(k) || k === '__proto__');
  if (bad.length) throw new DbErrorBadRequest(`invalid field name: ${bad.join(', ')}`);
};

/* a non-admin create/update may not point a carrier outside its own tenant */
const vetCarrierPayload = async(req) => {
  assertCanonicalKeys(req.body);
  if (req.user.hasAdminAuth) return;
  const {service_provider_sid, account_sid} = req.body;
  if (service_provider_sid && service_provider_sid !== await callerSpSid(req)) {
    throw new DbErrorForbidden('insufficient privileges');
  }
  if (account_sid) {
    const allowed = req.user.hasAccountAuth ?
      account_sid === req.user.account_sid :
      await spOfAccount(account_sid) === req.user.service_provider_sid;
    if (!allowed) throw new DbErrorForbidden('insufficient privileges');
  }
};

module.exports = {
  assertCanonicalKeys,
  assertCarrierOwned,
  assertCarrierUsable,
  vetCarrierPayload,
};
