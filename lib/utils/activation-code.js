const {randomInt} = require('crypto');

/* The code that proves possession of a mailbox or phone must be a server
 * secret. It used to arrive in the request body, so the caller could "verify"
 * an address it had never read. Six digits, uniform, from the CSPRNG. */
const generateActivationCode = () => String(randomInt(0, 1000000)).padStart(6, '0');

module.exports = {generateActivationCode};
