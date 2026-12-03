const getMysqlConnection = require('./mysql');
const promisePool = require('./pool');
const {escapeId} = require('mysql2');

/**
 * the column list for an INSERT/UPDATE ... SET from an object.  The pools set
 * stringifyObjects, so `SET ?` no longer expands an object; this does it
 * explicitly.  Keys are escaped as single identifiers (no table.column).
 */
const setClause = (obj) => {
  const cols = Object.keys(obj);
  return {
    sql: cols.map((c) => `${escapeId(c, true)} = ?`).join(', '),
    values: cols.map((c) => obj[c])
  };
};

module.exports = {
  getMysqlConnection,
  promisePool,
  setClause
};
