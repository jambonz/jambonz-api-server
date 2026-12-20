const Ajv = require('ajv');
const assert = require('assert');

const ajv = new Ajv();
const schemaSchema = require('./appenv_schemaSchema.json');
const egressGuard = require('./egress-guard');


const validateAppEnvSchema = (schema) => {
  const validate = ajv.compile(schemaSchema);
  return validate(schema);
};

//Currently this request is not signed with the webhook secret as it is outside an account
const fetchAppEnvSchema = async(logger, url) => {
  // Translate WebSocket URLs to HTTP equivalents (case-insensitive)
  let fetchUrl = url;
  if (url.toLowerCase().startsWith('ws://')) {
    fetchUrl = 'http://' + url.substring(5);
  } else if (url.toLowerCase().startsWith('wss://')) {
    fetchUrl = 'https://' + url.substring(6);
  }

  try {
    /* This fetches a URL the caller typed, from GET /AppEnv as well as from the
     * application routes, so the check lives here where every caller passes
     * through it. With the guard on, a redirect is not followed either: a public
     * address could otherwise 3xx the request on to an internal one. */
    const reason = await egressGuard.checkUrl(fetchUrl);
    if (reason) {
      logger.info({url: fetchUrl, reason}, 'app env schema fetch refused');
      return false;
    }
    const response = await fetch(fetchUrl, {
      method: 'OPTIONS',
      headers: {
        Accept: 'application/json'
      },
      redirect: egressGuard.isEnabled() ? 'manual' : 'follow'
    });
    if (!response.ok) {
      logger.info(`Failure to fetch app env schema ${response.status} ${response.statusText}`);
      return false;
    }
    const schema = await response.json();
    return schema;
  }
  catch (e) {
    logger.info(`Failure to fetch app env schema ${e}`);
    return false;
  }
};

const validateAppEnvData = async(schema, data) => {
  const schemaKeys = Object.keys(schema);
  const dataKeys = Object.keys(data);
  let errorMsg = false;
  // Check for required keys
  schemaKeys.forEach((k) => {
    if (schema[k].required) {
      if (!dataKeys.includes(k)) {
        errorMsg = `Missing required value env_vars.${k}`;
        console.log(errorMsg);
      }
    }
  });
  //Validate the values
  dataKeys.forEach((k) => {
    if (schemaKeys.includes(k)) {
      try {
        // Check value is correct type
        assert(typeof data[k] == schema[k].type);
        // if enum check value is valid
        if (schema[k].enum) {
          assert(schema[k].enum.includes(data[k]));
        }
      } catch (error) {
        errorMsg = `Invalid value/type for env_vars.${k}`;
      }
    }
  });
  return errorMsg;
};

module.exports = {
  validateAppEnvSchema,
  fetchAppEnvSchema,
  validateAppEnvData
};
