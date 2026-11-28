// Run:  npm test
const { test, before, after, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { tmpdir } = require('node:os');
const path = require('node:path');

const PORT = 3917;
const ORIGIN = `http://127.0.0.1:${PORT}`;
let server, emails, calls, visitor = 0;

before(async () => {
  // Started outside the project folder so dotenv cannot load the real .env
  server = spawn(process.execPath,
    ['-r', path.join(__dirname, 'stubs.js'), path.join(__dirname, '..', 'server.js')],
    { cwd: tmpdir(), stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
      env: { PORT: String(PORT), RESEND_API_KEY: 're_dummy', GROQ_API_KEY: 'dummy' } });
  server.on('message', (m) => (m.email ? emails.push(m.email) : calls.push(m.model)));
  await new Promise((resolve, reject) => {
    server.once('exit', () => reject(new Error('Server did not start')));
    server.stdout.once('data', resolve);
  });
  server.stdout.resume();
});
after(() => server.kill());
beforeEach(() => { emails = []; calls = []; });

// Each request comes from a new address, so the rate limit does not get in the way
async function post(route, body, ip = `visitor-${++visitor}`) {
  const res = await fetch(ORIGIN + route, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Real-IP': ip }, body: JSON.stringify(body) });
  await res.text();
  await new Promise((r) => setImmediate(r));
  return res.status;
}
const chat = (message, sessionId) => post('/api/chat', { message, sessionId });

const EVIL = '<img src=x onerror="a()">';

test('contact email escapes every typed field and keeps the subject on one line', async () => {
  const body = Object.fromEntries(['email', 'phone', 'package', 'business', 'message'].map((k) => [k, EVIL]));
  assert.equal(await post('/api/contact', { ...body, name: `${EVIL}\r\nBcc: x` }), 200);
  assert.equal(emails.length, 1);
  assert.doesNotMatch(emails[0].html, /<img|onerror="/);
  assert.match(emails[0].html, /&lt;img src=x/);
  assert.doesNotMatch(emails[0].subject, /[\r\n]/);
});

test('lead email from the chat escapes every field', async () => {
  const keys = ['name', 'email', 'phone', 'industry', 'budget', 'timeline', 'referral', 'project', 'packageInterest'];
  const lead = Object.fromEntries(keys.map((k) => [k, EVIL]));
  assert.equal(await chat(`REPLY:Thanks LEAD_DATA:${JSON.stringify(lead)}`, 'lead'), 200);
  assert.equal(emails.length, 1);
  assert.doesNotMatch(emails[0].html, /<img|onerror="/);
});

test('contact rejects fields that are not text', async () => {
  assert.equal(await post('/api/contact', { name: { a: 1 }, email: 'a@b.co', message: 'hi' }), 400);
  assert.equal(emails.length, 0);
});

test('chat rejects bad or oversized input', async () => {
  assert.equal(await chat('x'.repeat(2001), 's'), 400);
  assert.equal(await chat({ a: 1 }, 's'), 400);
  assert.equal(await chat('hi', ['s']), 400);
  assert.equal(await chat('hi', 's'.repeat(101)), 400);
  assert.equal(calls.length, 0);
  assert.equal(await chat('x'.repeat(2000), 's'), 200);
});

test('a session id that is a built-in object name does not crash the server', async () => {
  assert.equal(await chat('hi', '__proto__'), 200);
  assert.equal(await chat('hi', 'constructor'), 200);
});

test('history is capped', async () => {
  for (let i = 0; i < 40; i++) await chat(`m${i}`, 'long');
  assert.equal(calls.at(-1).length, 31); // system prompt + 30
  assert.equal(calls.at(-1).at(-1).content, 'm39');
});

test('idle sessions expire', async () => {
  await chat('remember me', 'idle');
  await chat('ADVANCE', 'other');
  await chat('back', 'idle');
  assert.equal(calls.at(-1).length, 2);
});

test('the oldest session is dropped when the store is full', async () => {
  await chat('first', 'oldest');
  for (let i = 0; i < 1000; i++) await chat('x', `fill-${i}`);
  await chat('again', 'oldest');
  assert.equal(calls.at(-1).length, 2);
});

test('the unauthenticated delete route is gone', async () => {
  assert.equal((await fetch(`${ORIGIN}/api/chat/s`, { method: 'DELETE' })).status, 404);
});

test('only the live site is allowed by CORS', async () => {
  const allowed = async (origin) => (await fetch(`${ORIGIN}/api/contact`,
    { method: 'OPTIONS', headers: { Origin: origin } })).headers.get('access-control-allow-origin');
  assert.equal(await allowed('https://pineydigital.com'), 'https://pineydigital.com');
  assert.equal(await allowed('https://example.com'), null);
});

test('rate limit answers 429 per visitor', async () => {
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push(await post('/api/contact', {}, 'same'));
  assert.deepEqual(codes, [400, 400, 400, 400, 400, 429]);
});
