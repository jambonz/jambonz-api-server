const router = require('express').Router();
//const debug = require('debug')('jambonz:api-server');
const short = require('short-uuid');
const translator = short();
const {validateEmail, emailSimpleText} = require('../../utils/email-utils');
const {promisePool} = require('../../db');
const {cacheClient} = require('../../helpers');
const sysError = require('../error');
const assert = require('assert');
const sql = `SELECT * from users user 
LEFT JOIN accounts AS acc 
ON acc.account_sid = user.account_sid 
WHERE user.email = ?`;

function createOauthEmailText(provider) {
  return `Hi there!

  Someone (presumably you!) requested to reset their password.
  However, the account associated with this email is using oauth identification via ${provider},
  Please change your password through that provider, if you wish to.
  
  If you did not make this request, please delete this email.  No further action is required.
  
  Best,
  
  Jambonz support team`;
}

/* How long a reset link stays valid. The link is a bearer credential for the
 * account until it is used, and a reset takes minutes, not an hour. */
const RESET_LINK_TTL_SECS = parseInt(process.env.JAMBONES_RESET_LINK_TTL_SECS || 900, 10);

function createResetEmailText(link) {
  assert(process.env.JAMBONZ_BASE_URL, 'process.env.JAMBONZ_BASE_URL is missing');
  const baseUrl = process.env.JAMBONZ_BASE_URL;

  return `Hi there!

  Someone (presumably you!) requested to reset their password.
  Please follow the link below to reset your password:
  
  ${baseUrl}/reset-password/${link}
  
  This link is valid for ${Math.round(RESET_LINK_TTL_SECS / 60)} minutes only, and can only be used once.
  If you did not make this request, please delete this email.  No further action is required.
  
  Best,
  
  Jambonz support team`;
}

router.post('/', async(req, res) => {
  const {logger, addKey} = req.app.locals;
  const {email} = req.body;

  let obj;
  try {
    if (!email || !validateEmail(email)) {
      logger.info({email}, 'Bad POST to /forgot-password is missing email or invalid email');
      return res.status(400).json({error: 'invalid or missing email'});
    }

    /* One answer whether or not the address has an account: a 400 here told
     * any unauthenticated caller which emails are registered. Unknown and
     * inactive addresses get the same 204, and no mail. */
    const [r] = await promisePool.query({sql, nestTables: true}, email);
    if (0 === r.length) {
      logger.info(`forgot-password: user not found: ${email}`);
      return res.sendStatus(204);
    }
    obj = r[0];
    if (!obj.user.is_active) {
      logger.info({user: obj.user.name}, 'forgot-password: user is inactive, no mail sent');
      return res.sendStatus(204);
    } else if (obj.acc.account_sid !== null && !obj.acc.is_active) {
      logger.info({account_sid: obj.acc.account_sid}, 'forgot-password: account is inactive, no mail sent');
      return res.sendStatus(204);
    }
    res.sendStatus(204);
  } catch (err) {
    sysError(logger, res, err);
    return;
  }

  if (obj.user.provider !== 'local') {
    /* send email indicating they need to change via their oauth provider */
    emailSimpleText(logger, email, 'Reset password request', createOauthEmailText(obj.user.provider));

  }
  else {
    /* generate a link for this user to reset, send email */
    const link = translator.generate();
    const redisKey = cacheClient.generateRedisKey('reset-link', link);
    try {
      /* awaited: fire-and-forget meant a redis failure still mailed a link
       * that had never been stored. The 204 has already gone out either way. */
      await addKey(redisKey, obj.user.user_sid, RESET_LINK_TTL_SECS);
      await emailSimpleText(logger, email, 'Reset password request', createResetEmailText(link));
    } catch (err) {
      logger.error({err}, 'forgot-password: error storing reset link or sending mail');
    }
  }

  /* The user's session is NOT revoked here: this endpoint is unauthenticated,
   * so doing so let anyone who knew an address log that person out at will.
   * change-password revokes the session when the password actually changes. */
});

module.exports = router;
