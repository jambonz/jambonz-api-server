const Model = require('./model');
const { promisePool, setClause } = require('../db');
class SystemInformation extends Model {
  constructor() {
    super();
  }

  static async add(body) {
    let [sysInfo] = await this.retrieveAll();
    const set = setClause(body);
    if (sysInfo) {
      await promisePool.query(`UPDATE ${this.table} SET ${set.sql}`, set.values);
    } else {
      await promisePool.query(`INSERT INTO ${this.table} SET ${set.sql}`, set.values);
    }
    [sysInfo] = await this.retrieveAll();
    return sysInfo;
  }
}

SystemInformation.table = 'system_information';
SystemInformation.fields = [
  {
    name: 'domain_name',
    type: 'string',
  },
  {
    name: 'sip_domain_name',
    type: 'string',
  },
  {
    name: 'monitoring_domain_name',
    type: 'string',
  },
  {
    name: 'private_network_cidr',
    type: 'string',
  },
];

module.exports = SystemInformation;
