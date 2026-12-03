/* credential fields that must never reach the logs, at the nesting depths we
 * actually log: a bare object, a wrapper ({user}, {payload}), a row array
 * ({r}, {users}) and a joined row ({obj: {user}}) */
const SECRET_KEYS = [
  'password', 'hashed_password', 'old_password', 'new_password', 'initial_password',
  /* bearer/API credentials */
  'token', 'api_key', 'apiKey', 'auth_token', 'authToken',
  /* speech / llm / storage vendor secrets */
  'secret', 'api_secret', 'secret_access_key', 'secret_key', 'service_key',
  'stt_api_key', 'tts_api_key', 'credential', 'access_key_id',
  /* single-use activation codes */
  'email_activation_code', 'phone_activation_code'
];
const redactPaths = SECRET_KEYS.flatMap((k) => [k, `*.${k}`, `*[*].${k}`, `*.*.${k}`]);

const opts = {
  level: process.env.JAMBONES_LOGLEVEL || 'info',
  redact: {
    paths: redactPaths,
    censor: '[REDACTED]'
  }
};
const pino = require('pino');
const logger = pino(opts);

module.exports = logger;
