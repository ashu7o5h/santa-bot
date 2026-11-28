
const db = require('./database');

const users = db.prepare(`
  SELECT user_id, msg_count
  FROM users
  ORDER BY msg_count DESC
`).all();

console.table(users);
