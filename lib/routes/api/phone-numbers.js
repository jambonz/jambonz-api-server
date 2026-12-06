const router = require('express').Router();
const {DbErrorBadRequest, DbErrorForbidden} = require('../../utils/errors');
const PhoneNumber = require('../../models/phone-number');
const VoipCarrier = require('../../models/voip-carrier');
const Account = require('../../models/account');
const decorate = require('./decorate');
const {promisePool} = require('../../db');
const {e164} = require('../../utils/phone-number-utils');
const preconditions = {
  'add': validateAdd,
  'delete': checkInUse,
  'update': validateUpdate
};
const sysError = require('../error');
const { parsePhoneNumberSid } = require('./utils');
const hasWhitespace = (str) => /\s/.test(str);


/* check for required fields when adding */
async function validateAdd(req) {
  try {
    if (process.env.JAMBONES_ADMIN_CARRIER == 1 && (!req.user.hasScope('service_provider')
      && !req.user.hasScope('admin'))) {
      throw new DbErrorBadRequest('insufficient privileges');
    }

    /* account level user can only act on carriers associated to his/her account */
    if (req.user.hasAccountAuth) {
      req.body.account_sid = req.user.account_sid;
    }

    if (req.user.hasServiceProviderAuth) {
      req.body.service_provider_sid = req.user.service_provider_sid;
    }

    if (!req.body.number) throw new DbErrorBadRequest('number is required');
    if (hasWhitespace(req.body.number)) throw new DbErrorBadRequest('number cannot contain whitespace');
    const formattedNumber = e164(req.body.number);
    req.body.number = formattedNumber;
  } catch (err) {
    throw new DbErrorBadRequest(err.message);
  }

  /* An account brings numbers in on a carrier it owns, or on a shared
   * (service-provider-level) trunk of its own service provider. The carrier is
   * mandatory: a carrier-less row would claim the number for this account
   * while routing nothing through a trunk the account controls. */
  if (req.user.hasAccountAuth && !req.body.voip_carrier_sid) {
    throw new DbErrorBadRequest('voip_carrier_sid is required: numbers must be attached to a carrier');
  }

  /* check that voip carrier exists */
  if (req.body.voip_carrier_sid) {
    const result = await VoipCarrier.retrieve(req.body.voip_carrier_sid);
    if (!result || result.length === 0) {
      throw new DbErrorBadRequest(`voip_carrier not found for sid ${req.body.voip_carrier_sid}`);
    }
    const carrier = result[0];
    if (carrier.account_sid && req.body.account_sid && req.body.account_sid !== carrier.account_sid) {
      throw new DbErrorBadRequest('voip_carrier_sid does not belong to the account');
    }
    if (req.user.hasAccountAuth && !carrier.account_sid) {
      /* shared (service-provider-level) trunk: only within the caller's own SP,
       * or an account could take inbound calls arriving on another SP's trunk */
      const [acct] = await Account.retrieve(req.user.account_sid) || [];
      if (!acct || acct.service_provider_sid !== carrier.service_provider_sid) {
        throw new DbErrorBadRequest('voip_carrier_sid does not belong to the account');
      }
    }
  }
}

/* can not delete a phone number if it in use */
async function checkInUse(req, sid) {
  const phoneNumber = await PhoneNumber.retrieve(sid);
  if (req.user.hasAccountAuth) {
    if (phoneNumber && phoneNumber.length && phoneNumber[0].account_sid !== req.user.account_sid) {
      throw new DbErrorForbidden('insufficient privileges');
    }
  }
  if (!req.user.hasAccountAuth && phoneNumber.account_sid) {
    throw new DbErrorForbidden('insufficient privileges');
  }
}

/* can not change number or voip carrier */
async function validateUpdate(req, sid) {
  if (req.body.voip_carrier_sid) throw new DbErrorBadRequest('voip_carrier_sid may not be modified');
  if (req.body.number) throw new DbErrorBadRequest('number may not be modified');

  const phoneNumber = await PhoneNumber.retrieve(sid);
  if (req.user.hasAccountAuth) {
    if (phoneNumber && phoneNumber.length && phoneNumber[0].account_sid !== req.user.account_sid) {
      throw new DbErrorForbidden('insufficient privileges');
    }
  }
  if (req.user.hasServiceProviderAuth) {
    let service_provider_sid;

    if (!phoneNumber[0].service_provider_sid) {
      const [r] = await Account.retrieve(phoneNumber[0].account_sid);
      service_provider_sid = r.service_provider_sid;
    } else {
      service_provider_sid = phoneNumber[0].service_provider_sid;
    }

    if (phoneNumber && phoneNumber.length && service_provider_sid !== req.user.service_provider_sid) {
      throw new DbErrorForbidden('insufficient privileges');
    }
  }
  // TODO: if we are assigning to an account, verify it exists

  // TODO: if we are assigning to an application, verify it is associated to the same account

  // TODO: if we are removing from an account, verify we are also removing from application.
}

decorate(router, PhoneNumber, ['add', 'update', 'delete'], preconditions);

/* list */
router.get('/', async(req, res) => {
  const logger = req.app.locals.logger;
  const {service_provider_sid: query_service_provider_sid,
    account_sid: query_account_sid, filter, page, page_size} = req.query;
  const isPaginationRequest = page !== null && page !== undefined;
  let service_provider_sid = null, account_sid = query_account_sid;
  if (req.user.hasAccountAuth) {
    account_sid = req.user.account_sid;
  } else if (req.user.hasServiceProviderAuth) {
    service_provider_sid = req.user.service_provider_sid;
  } else {
    // admin user can query all phone numbers
    service_provider_sid = query_service_provider_sid;
    account_sid = query_account_sid;
  }
  try {
    let total = 0;
    if (isPaginationRequest) {
      total = await PhoneNumber.countAll({service_provider_sid, account_sid, filter});
    }
    const results = await PhoneNumber.retrieveAllByCriteria({
      service_provider_sid, account_sid, filter, page, page_size
    });
    const body = isPaginationRequest ? {
      total,
      page: Number(page),
      page_size: Number(page_size),
      data: results,
    } : results;

    res.status(200).json(body);
  } catch (err) {
    sysError(logger, res, err);
  }
});

/* retrieve */
router.get('/:sid', async(req, res) => {
  const logger = req.app.locals.logger;
  try {
    const sid = parsePhoneNumberSid(req);
    const account_sid = req.user.hasAccountAuth ? req.user.account_sid : null;
    const results = await PhoneNumber.retrieve(sid, account_sid);
    if (results.length === 0) return res.status(404).end();

    if (req.user.hasServiceProviderAuth && results.length === 1) {
      const account_sid = results[0].account_sid;
      const [r] = await promisePool.execute(
        'SELECT service_provider_sid from accounts WHERE account_sid = ?', [account_sid]);
      if (r.length === 1 && r[0].service_provider_sid !== req.user.service_provider_sid) {
        throw new DbErrorBadRequest('insufficient privileges');
      }
    }
    if (req.user.hasAccountAuth && results.length > 1) {
      return res.status(200).json(results.filter((r) => r.phone_number_sid === sid)[0]);
    }
    return res.status(200).json(results[0]);
  }
  catch (err) {
    sysError(logger, res, err);
  }
});

module.exports = router;
