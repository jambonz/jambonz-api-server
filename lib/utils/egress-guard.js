const {BlockList, isIP} = require('net');
const dns = require('dns').promises;

/* Customer-supplied destinations that the platform will connect to --
 * webhook URLs, an S3-compatible endpoint, a SIP URI -- must not point at
 * the platform's own network. Left unchecked they turn api-server into a port
 * scanner and a proxy to the cloud metadata service.
 *
 * Opt-in: self-hosted deployments legitimately hook to private addresses,
 * often the same box. Hosted operators set JAMBONES_BLOCK_PRIVATE_EGRESS=1.
 *
 * This is a write-time check on the string and on what the name resolves to
 * right now. It closes the direct and the plain-DNS cases; DNS rebinding can
 * only be closed by re-checking the resolved address at connect time in the
 * component that connects (feature-server for webhooks). */

const isEnabled = () => ['1', 'true', 'yes'].includes(String(process.env.JAMBONES_BLOCK_PRIVATE_EGRESS).toLowerCase());

const blocked = new BlockList();
/* v4: this-host, private (RFC1918), loopback, link-local (incl. cloud
 * metadata), CGNAT (RFC6598), IETF protocol assignments, benchmarking,
 * multicast, reserved/broadcast */
[
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
].forEach(([net, prefix]) => blocked.addSubnet(net, prefix, 'ipv4'));
/* v6: unspecified, loopback, unique-local, link-local, multicast; v4-mapped
 * addresses are unwrapped below and checked as v4 */
[
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
].forEach(([net, prefix]) => blocked.addSubnet(net, prefix, 'ipv6'));

/* names that resolve to the local host or a metadata service without ever
 * touching public DNS */
const BLOCKED_NAMES = ['localhost', 'metadata.google.internal', 'metadata', 'instance-data'];
const BLOCKED_SUFFIXES = ['.localhost', '.internal', '.local'];

const isBlockedAddress = (addr) => {
  let a = addr;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(a);
  if (mapped) a = mapped[1];
  const family = isIP(a);
  if (!family) return true;
  return blocked.check(a, family === 6 ? 'ipv6' : 'ipv4');
};

/**
 * Decide whether the platform may connect to this host.
 * @param {string} hostname - a hostname or IP literal (v6 may be bracketed)
 * @returns {Promise<string|false>} a reason it is refused, or false if allowed
 */
const checkHostname = async(hostname) => {
  if (!isEnabled()) return false;
  if (!hostname) return 'destination host is missing';
  const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();

  if (BLOCKED_NAMES.includes(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    return 'destination must be a public address';
  }
  if (isIP(host)) {
    return isBlockedAddress(host) ? 'destination must be a public address' : false;
  }
  let addresses;
  try {
    addresses = await dns.lookup(host, {all: true, verbatim: true});
  } catch (err) {
    return `destination host ${host} could not be resolved`;
  }
  if (!addresses.length) return `destination host ${host} could not be resolved`;
  if (addresses.some(({address}) => isBlockedAddress(address))) {
    return 'destination must be a public address';
  }
  return false;
};

/**
 * Same check for a URL string (http/https/ws/wss).
 * @returns {Promise<string|false>}
 */
const checkUrl = async(s) => {
  if (!isEnabled()) return false;
  let url;
  try {
    url = new URL(s);
  } catch (err) {
    return 'URL is invalid';
  }
  return checkHostname(url.hostname);
};

/* host part of a SIP URI: sip:user@host:port;params or sips:host */
const sipUriHost = (uri) => {
  const m = /^sips?:(?:[^@]*@)?(\[[^\]]+\]|[^:;>?\s]+)/i.exec(String(uri).trim());
  return m ? m[1] : null;
};

/**
 * Same check for a value that may be a full URL, a bare hostname, or
 * host:port. Speech vendors are configured both ways (a Riva server as
 * host:port, a custom STT endpoint as a wss:// URL, speechmatics as a bare
 * hostname), and all of them are equally usable as a destination.
 * @returns {Promise<string|false>}
 */
const checkHostOrUrl = async(s) => {
  if (!isEnabled()) return false;
  const value = String(s || '').trim();
  if (!value) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return checkUrl(value);
  /* bare host, host:port, or a bracketed v6 literal with optional port */
  const m = /^(\[[^\]]+\]|[^:/?#]+)(?::\d+)?$/.exec(value);
  if (!m) return 'destination is not a valid host';
  return checkHostname(m[1]);
};

module.exports = {checkHostname, checkUrl, checkHostOrUrl, sipUriHost, isBlockedAddress, isEnabled};
