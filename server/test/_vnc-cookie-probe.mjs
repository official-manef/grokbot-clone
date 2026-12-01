/**
 * A cookie that is not valid percent-encoding must not exit the server.
 *
 * `userFromCookieHeader` called `decodeURIComponent` bare, and it runs inside the VNC
 * `upgrade` listener — where Node has no try/catch. So `Cookie: grokbot_session=%`
 * from a peer with no session was an uncaught `URIError` that killed the process, every
 * user's turn and every scheduler with it. The URL guard added for the neighbouring
 * case does not cover it: that try/catch ends before the cookie is read.
 *
 * Its own probe rather than a case in `_vnc-upgrade-malformed-probe.mjs`, deliberately:
 * a crashing case kills the shared child, so all five neighbouring results would be
 * lost with it and a real regression would read as "no result". One crash, one child.
 *
 *   node --import tsx server/test/_vnc-cookie-probe.mjs '{"cookie":"%"}'
 */
import http from 'node:http';
import net from 'node:net';

const spec = JSON.parse(process.argv[2] ?? '{}');

const { attachVncRelay } = await import('../src/vnc.ts');

// `session: true` seeds a real row so the "a valid cookie still authenticates" control can
// mean what it says. Without it, the old control sent an unknown token, got the same 401 as
// no cookie at all, and so asserted the inverse of its own name.
const SESSION_TOKEN = 'probe-real-session';
if (spec.session) {
  const { db, now } = await import('../src/db.ts');
  db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u1', 'u1@example.test', 'U1', now());
  db.prepare('INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run('b1', 'u1', 'B1', now(), now());
  db.prepare('INSERT INTO auth_sessions(token,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(SESSION_TOKEN, 'u1', now(), now() + 3_600_000);
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('ok');
});
attachVncRelay(server);
await new Promise((res) => server.listen(0, '127.0.0.1', res));
const port = server.address().port;

const upgradeStatus = await new Promise((resolve) => {
  const sock = net.connect({ port, host: '127.0.0.1' });
  let buf = '';
  sock.setTimeout(15_000, () => { sock.destroy(); resolve(null); });
  sock.on('connect', () => {
    const path = spec.bot ? `/api/bots/${spec.bot}/screen` : '/api/bots/b1/screen';
    const lines = [
      `GET ${path} HTTP/1.1`,
      'Host: grok.example',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Version: 13',
      'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
      'Sec-WebSocket-Protocol: binary',
      `Cookie: grokbot_session=${spec.cookie ?? ''}`,
    ];
    if (spec.origin) lines.push(`Origin: ${spec.origin}`);
    sock.write(lines.join('\r\n') + '\r\n\r\n');
  });
  const done = () => {
    const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
    resolve(m ? Number(m[1]) : null);
  };
  sock.on('data', (d) => {
    buf += d.toString();
    if (/^HTTP\/1\.1 \d{3}/.test(buf)) { sock.destroy(); done(); }
  });
  sock.on('error', done);
  sock.on('close', done);
});

/** Asked from outside: a process that died cannot answer, which is the whole point. */
const alive = await new Promise((resolve) => {
  const req = http.get({ port, host: '127.0.0.1', path: '/after' }, (res) => {
    let body = '';
    res.on('data', (d) => { body += d; });
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', (e) => resolve({ status: null, body: String(e.code ?? e) }));
  req.setTimeout(5_000, () => { req.destroy(); resolve({ status: null, body: 'timeout' }); });
});

process.stdout.write('@@PROBE@@' + JSON.stringify({ upgradeStatus, alive }) + '\n');
server.close();
process.exit(0);
