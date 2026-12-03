const router = require('express').Router();
//const debug = require('debug')('jambonz:api-server');
const {DbErrorBadRequest} = require('../../utils/errors');
const {promisePool} = require('../../db');
const {verifyPassword, generateHashedPassword} = require('../../utils/password-utils');
const {cacheClient} = require('../../helpers');
const jwt = require('jsonwebtoken');
const sysError = require('../error');
const retrievePermissionsSql = `
SELECT p.name 
FROM permissions p, user_permissions up 
WHERE up.permission_sid = p.permission_sid 
AND up.user_sid = ? 
`;

const validateRequest = (req) => {
  const {email, password} = req.body || {};

  /* check required properties are there */
  if (!email || !password) throw new DbErrorBadRequest('missing email or password');
};

/* A wrong password and an unknown address must look the same from outside:
 * same status and the same password-hash cost, or the response tells the
 * caller which addresses have accounts. This hash is only compared against. */
const dummyHash = generateHashedPassword(`${Date.now()}-${Math.random()}`);

/* same knobs as /login */
const MAX_LOGIN_ATTEMPTS = parseInt(process.env.LOGIN_ATTEMPTS_MAX_RETRIES || 6, 10);
const LOGIN_ATTEMPTS_TIME = parseInt(process.env.LOGIN_ATTEMPTS_TIME || 1800, 10);

/* A password-reset link used to buy a FULL account jwt every time it was
 * presented here, for its whole lifetime; only change-password consumed it.
 * The reset page needs it twice (here for a token, then change-password), so
 * rather than consume it here we cap how often it may be exchanged (above 1
 * so a reload of the reset page still works), and the token minted from it is
 * short-lived and confined to finishing the reset (restrictResetToken). */
const MAX_SIGNINS_PER_RESET_LINK = parseInt(process.env.JAMBONES_MAX_SIGNINS_PER_RESET_LINK || 3, 10);
/* same env var and default as forgot-password.js: the counter must not expire
 * before the link it guards */
const RESET_LINK_TTL_SECS = parseInt(process.env.JAMBONES_RESET_LINK_TTL_SECS || 900, 10);
const RESET_TOKEN_TTL_SECS = parseInt(process.env.JAMBONES_RESET_TOKEN_TTL_SECS || 600, 10);

router.post('/', async(req, res) => {
  const {logger, retrieveKey, incrKey} = req.app.locals;
  const {email, password, link} = req.body;
  let user;
  let isResetLink = false;

  try {
    if (link) {
      const key = `reset-link:${link}`;
      const user_sid = await retrieveKey(key);
      logger.debug({user_sid}, 'retrieved user from link');
      if (!user_sid) {
        return res.sendStatus(403);
      }

      /* bound how often one link may be exchanged for a token; the link itself
       * stays in place so change-password can still redeem it */
      const countKey = `reset-link-signins:${link}`;
      const used = parseInt(await cacheClient.get(countKey) || 0, 10);
      if (used >= MAX_SIGNINS_PER_RESET_LINK) {
        logger.info({user_sid, used}, 'signin: reset link has been exchanged too many times');
        return res.sendStatus(403);
      }
      await cacheClient.set({redisKey: countKey, value: `${used + 1}`, time: RESET_LINK_TTL_SECS});

      isResetLink = true;
      const [r] = await promisePool.query('SELECT * from users WHERE user_sid = ?', user_sid);
      if (0 === r.length) return res.sendStatus(404);
      user = r[0];
    }
    else {
      validateRequest(req);
      const [r] = await promisePool.query(
        'SELECT * from users WHERE email = ? AND provider=\'local\' AND email_validated=1', email);
      /* The failed-attempt counter is keyed on the submitted address when no
       * validated user matches, and on the user otherwise (the same key /login
       * uses), so both paths lock identically and stay indistinguishable. */
      const lockKey = `login:${0 === r.length ? `email:${email.trim().toLowerCase()}` : r[0].user_sid}`;
      if (await retrieveKey(lockKey) >= MAX_LOGIN_ATTEMPTS) {
        logger.info({lockKey}, 'signin: locked after too many failed attempts');
        return res.status(403)
          .json({error: 'Maximum login attempts reached. Please try again later or reset your password.'});
      }

      if (0 === r.length) {
        await verifyPassword(await dummyHash, password);
        logger.info({email}, 'signin: unknown user');
        await incrKey(lockKey, LOGIN_ATTEMPTS_TIME)
          .catch((err) => logger.error({err}, 'signin: error counting failed attempt in redis'));
        return res.sendStatus(403);
      }
      user = r[0];
      const isCorrect = await verifyPassword(user.hashed_password, password);
      if (!isCorrect) {
        const attempts = await incrKey(lockKey, LOGIN_ATTEMPTS_TIME)
          .catch((err) => logger.error({err}, 'signin: error counting failed attempt in redis'));
        if (attempts >= MAX_LOGIN_ATTEMPTS) {
          logger.info({user_sid: user.user_sid}, 'signin: user is now locked after too many failed attempts');
          return res.status(403)
            .json({error: `Maximum login attempts reached. Please try again in ${LOGIN_ATTEMPTS_TIME} seconds.`});
        }
        return res.sendStatus(403);
      }
    }
    logger.debug({user}, 'signin: retrieved user');

    const [a] = await promisePool.query('SELECT * from accounts WHERE account_sid = ?', user.account_sid);
    if (a.length !== 1) throw new Error('database error - account not found for user');

    const userProfile = Object.assign({}, {
      user_sid: user.user_sid,
      name: user.name,
      email: user.email,
      phone: user.phone,
      account_sid: user.account_sid,
      service_provider_sid: a[0].service_provider_sid,
      force_change: !!user.force_change,
      provider: user.provider,
      provider_userid: user.provider_userid,
      /* derived from placement, as GET /Users does; the users.scope column is
       * client-writable history and must not drive the portal's rendering */
      scope: user.account_sid ? 'account' : (user.service_provider_sid ? 'service_provider' : 'admin'),
      phone_validated: !!user.phone_validated,
      email_validated: !!user.email_validated
    }, {
      is_active: !!a[0].is_active,
      tutorial_completion: a[0].tutorial_completion,
      pristine: false
    });

    const [p] = await promisePool.query(retrievePermissionsSql, user.user_sid);
    const permissions = p.map((x) => x.name);

    /* a token obtained with a reset link proves possession of the link and
     * nothing more: short-lived, and carries the `reset` claim */
    const expiresIn = isResetLink ?
      RESET_TOKEN_TTL_SECS :
      parseInt(process.env.JWT_EXPIRES_IN || 60) * 60;
    // generate a json web token for this session
    const payload = {
      scope: 'account',
      permissions,
      user_sid: userProfile.user_sid,
      account_sid: userProfile.account_sid,
      service_provider_sid: userProfile.service_provider_sid,
      ...(isResetLink && {reset: true})
    };
    const token = jwt.sign(payload,
      process.env.JWT_SECRET,
      { expiresIn }
    );

    logger.debug({
      user_sid: userProfile.user_sid,
      account_sid: userProfile.account_sid
    }, 'generated jwt');

    res.json({jwt: token, ...userProfile});

    /* Store jwt based on user_id after successful login */
    await cacheClient.set({
      redisKey: cacheClient.generateRedisKey('jwt', userProfile.user_sid, 'v2'),
      value: token,
      time: expiresIn,
    });

  } catch (err) {
    sysError(logger, res, err);
  }
});


module.exports = router;
