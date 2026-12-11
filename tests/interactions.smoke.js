import assert from 'node:assert/strict';
import { randomInt, randomUUID } from 'node:crypto';
import handler from '../api/interactions.js';

const post = 'interaction-smoke-test';
const visitor = randomUUID();
const testIp = `198.51.100.${randomInt(1, 255)}`;
let rateLimitAttempts = 0;

async function call(method, { body, query = { post }, ip = testIp, origin } = {}) {
  const req = {
    method,
    body,
    query: method === 'GET' ? { ...query, visitor } : query,
    headers: {
      host: 'localhost:4321',
      'content-type': 'application/json',
      'x-forwarded-for': ip,
      ...(origin ? { origin } : {}),
    },
    socket: { remoteAddress: ip },
  };
  const res = {
    statusCode: 200,
    headers: {},
    payload: null,
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.payload = payload; return this; },
  };
  await handler(req, res);
  return res;
}

const like = () => call('POST', { body: { action: 'toggleLike', post, visitor } });
const comment = (content, extra = {}) => {
  return call('POST', {
    body: { action: 'comment', post, nickname: 'Smoke Tester', content, ...extra },
  });
};

const initial = await call('GET');
assert.equal(initial.statusCode, 200);
assert.ok(Array.isArray(initial.payload.comments));

const firstView = await call('POST', { body: { action: 'view', post } });
assert.equal(firstView.statusCode, 200);
assert.ok(Number.isSafeInteger(firstView.payload.views));
assert.ok(firstView.payload.views >= 1);

const secondView = await call('POST', { body: { action: 'view', post } });
assert.equal(secondView.statusCode, 200);
assert.equal(secondView.payload.views, firstView.payload.views + 1);

const invalidView = await call('POST', { body: { action: 'view', post: '../invalid' } });
assert.equal(invalidView.statusCode, 400);

const liked = await like();
assert.equal(liked.statusCode, 200);
assert.equal(liked.payload.liked, true);
assert.ok(liked.payload.likes >= 1);

const likedState = await call('GET');
assert.equal(likedState.payload.liked, true);

const unliked = await like();
assert.equal(unliked.payload.liked, false);
assert.equal(unliked.payload.likes, liked.payload.likes - 1);

const parent = await comment('Top-level <script>window.bad = true</script> comment');
assert.equal(parent.statusCode, 201);
assert.ok(parent.payload.comment.id);
assert.equal(parent.payload.comment.content, 'Top-level <script>window.bad = true</script> comment');

const reply = await comment('A reply', { parentId: parent.payload.comment.id });
assert.equal(reply.statusCode, 201);
assert.equal(reply.payload.comment.parent_id, parent.payload.comment.id);
rateLimitAttempts = 2;

const nested = await comment('Nested replies are rejected', { parentId: reply.payload.comment.id });
assert.equal(nested.statusCode, 400);
// Rate limiting happens before reply-target validation, so this also counts.
rateLimitAttempts = 3;

const spam = await comment('bot', { website: 'https://spam.invalid' });
assert.equal(spam.statusCode, 201);
assert.equal(spam.payload.ok, true);
assert.equal(spam.payload.comment, undefined);

const crossOrigin = await call('POST', {
  body: { action: 'toggleLike', post, visitor },
  origin: 'https://attacker.invalid',
});
assert.equal(crossOrigin.statusCode, 403);

// Three attempts already count toward the limit. Two more are allowed;
// the next request from this IP must be rejected.
while (rateLimitAttempts < 5) {
  const result = await comment(`Rate limit filler ${rateLimitAttempts}`);
  assert.equal(result.statusCode, 201);
  rateLimitAttempts += 1;
}
const limited = await comment('This should be rate limited');
assert.equal(limited.statusCode, 429);

const final = await call('GET');
const finalComments = final.payload.comments;
assert.ok(finalComments.some((item) => item.id === parent.payload.comment.id));
assert.ok(finalComments.some((item) => item.id === reply.payload.comment.id));
assert.ok(!finalComments.some((item) => item.content === 'bot'));

console.log(JSON.stringify({
  ok: true,
  checks: ['GET', 'views increment', 'invalid view rejection', 'like/unlike', 'comment', 'reply', 'nested-reply rejection', 'honeypot', 'origin check', 'rate limit'],
  testPost: post,
  commentsToClean: finalComments.length,
}, null, 2));
