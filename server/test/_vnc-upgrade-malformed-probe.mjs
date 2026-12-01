/**
 * Fires malformed WebSocket upgrades at a real `attachVncRelay` handler, then asks the
 * same server to serve ordinary traffic.
 *
 * The crash this covers lived in the URL parse, inside an `upgrade` listener, where a
 * throw is an `uncaughtException` — so the only honest probe is a child process whose
 * exit status says whether the handler survived. A stubbed socket would prove nothing:
 * it never reaches the parser that throws.
 *
 * The header cases need a real session, otherwise the 401 wall answers before
 * `handleUpgrade` is ever asked to parse anything.
 *
 *   node --import tsx server/test/_vnc-upgrade-malformed-probe.mjs
 */
import http from 'node:http';
import net from 'node:net';

const { attachVncRelay } = await import('../src/vnc.ts');
const { db, now } = await import('../src/db.ts');

db.prepare('INSERT INTO users(id,email,name,created_at) VALUES (?,?,?,?)').run('u1', 'u1@example.test', 'U1', now());
db.prepare('INSERT INTO bots(id,user_id,name,created_at,updated_at) VALUES (?,?,?,?,?)').run('b1', 'u1', 'B1', now(), now());
db.prepare('INSERT INTO auth_sessions(token,user_id,created_at,expires_at) VALUES (?,?,?,?)').run(
  'probe-session',
  'u1',
  now(),
  now() + 3_600_000,
);

const server = http.createServer((_req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain' });
  res.end('ok');
});
attachVncRelay(server);
await new Promise((res) => server.listen(0, '127.0.0.1', res));
const port = server.address().port;

const WS_HEADERS = [
  'Host: grok.example',
  'Upgrade: websocket',
  'Connection: Upgrade',
  'Sec-WebSocket-Version: 13',
  'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==',
  'Sec-WebSocket-Protocol: binary',
];

/**
 * Send raw bytes and read whatever comes back. `status` is null when the peer closed
 * without a status line — accepted only for the deliberately truncated case.
 */
function raw(requestLines, { destroyAfterMs = null } = {}) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    let buf = '';
    let sawError = null;
    sock.setTimeout(15_000, () => {
      sock.destroy();
      resolve({ status: null, error: 'timeout', raw: buf });
    });
    sock.on('connect', () => {
      sock.write(requestLines.join('\r\n') + '\r\n\r\n');
      if (destroyAfterMs !== null) setTimeout(() => sock.destroy(), destroyAfterMs);
    });
    const done = () => {
      const m = /^HTTP\/1\.1 (\d{3})/.exec(buf);
      resolve({ status: m ? Number(m[1]) : null, error: sawError, raw: buf.slice(0, 120) });
    };
    sock.on('data', (d) => {
      buf += d.toString();
      if (/^HTTP\/1\.1 \d{3}/.test(buf)) {
        sock.destroy();
        done();
      }
    });
    // A reset here is the server hanging up on a request it refused; the status line,
    // when one was sent, has already been collected.
    sock.on('error', (e) => {
      sawError = e.code ?? String(e);
      done();
    });
    sock.on('close', done);
  });
}

/** Ordinary HTTP request: 200 here is the proof the process is still serving. */
function alive() {
  return new Promise((resolve) => {
    const req = http.get({ port, host: '127.0.0.1', path: '/health-probe' }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (e) => resolve({ status: null, body: String(e.code ?? e) }));
    req.setTimeout(5_000, () => { req.destroy(); resolve({ status: null, body: 'timeout' }); });
  });
}

const cases = {};

// The exact request line from the bug report: `new URL('//[::1', 'http://x')` throws.
cases.malformedUrl = await raw(['GET //[::1 HTTP/1.1', ...WS_HEADERS]);
cases.aliveAfterMalformedUrl = await alive();

// Past the path match, so the upgrade reaches `wss.handleUpgrade`. A missing key is a
// header ws refuses; the point is that the refusal is answered on the socket and never
// becomes a throw in the listener.
cases.missingKey = await raw([
  'GET /api/bots/b1/screen HTTP/1.1',
  ...WS_HEADERS.filter((h) => !h.startsWith('Sec-WebSocket-Key')),
  'Cookie: grokbot_session=probe-session',
]);
cases.aliveAfterBadHeaders = await alive();

// A peer that vanishes mid-request must not leave a write to a dead socket as a throw.
cases.abruptClose = await raw(
  ['GET /api/bots/b1/screen HTTP/1.1', ...WS_HEADERS, 'Cookie: grokbot_session=probe-session'],
  { destroyAfterMs: 0 },
);
cases.aliveAfterAbruptClose = await alive();

// The refusals that were already right must still be right.
cases.foreignOrigin = await raw([
  'GET /api/bots/b1/screen HTTP/1.1',
  ...WS_HEADERS,
  'Origin: https://evil.example',
  'Cookie: grokbot_session=probe-session',
]);
cases.noSession = await raw(['GET /api/bots/b1/screen HTTP/1.1', ...WS_HEADERS]);
// Not ours. This server registers the only `upgrade` listener, so a silent `return`
// left the peer holding an unauthenticated socket for as long as it liked. No
// `destroyAfterMs` here: the probe must observe the **server** closing it, not close it
// itself and then call the result "untouched".
cases.unrelatedPath = await raw(['GET /not-ours HTTP/1.1', ...WS_HEADERS, 'Cookie: grokbot_session=probe-session']);

process.stdout.write('@@PROBE@@' + JSON.stringify(cases) + '\n');
server.close();
process.exit(0);
