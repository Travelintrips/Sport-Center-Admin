// Test subprocess only: allow PostgreSQL, ephemeral Supertest HTTP and browser pipes.
const net = require('node:net');
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const opt = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof opt === 'object' ? opt.host : args[1];
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error('SC934_NON_LOOPBACK_CONNECTION_BLOCKED');
  }
  return original.apply(this,args);
};
