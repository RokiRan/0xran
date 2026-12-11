import { createHmac } from 'node:crypto';

const POST_SLUG = /^[a-z0-9][a-z0-9-]{0,149}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const JSON_LIMIT = 16 * 1024;

const isPostSlug = (value) => typeof value === 'string' && POST_SLUG.test(value);
const isUuid = (value) => typeof value === 'string' && UUID.test(value);

function config() {
  const url = process.env.SUPABASE_URL?.replace(/\/$/, '');
  const key = process.env.SUPABASE_SECRET_KEY;
  const salt = process.env.INTERACTION_IP_SALT;
  if (!url || !key || !salt) throw new Error('NOT_CONFIGURED');
  return { url, key, salt };
}

async function supabase(path, { method = 'GET', body, prefer, headers = {} } = {}) {
  const { url, key } = config();
  const response = await fetch(`${url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(prefer ? { Prefer: prefer } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const text = await response.text();
  if (!response.ok) {
    let detail = text.slice(0, 300);
    try {
      const parsed = JSON.parse(text);
      detail = parsed.message || parsed.code || detail;
    } catch {}
    throw new Error(`Supabase ${response.status}: ${detail}`);
  }
  return { response, data: text ? JSON.parse(text) : null };
}

function respond(res, status, payload, headers = {}) {
  res.setHeader('Cache-Control', 'no-store');
  for (const [key, value] of Object.entries(headers)) res.setHeader(key, value);
  return res.status(status).json(payload);
}

function parseBody(req) {
  const length = Number(req.headers['content-length'] || 0);
  if (length > JSON_LIMIT) throw new Error('PAYLOAD_TOO_LARGE');
  const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('INVALID_BODY');
  return body;
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function cleanText(value) {
  return typeof value === 'string'
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim()
    : '';
}

function textLength(value) {
  return [...value].length;
}

function normalizeComment(body) {
  const nickname = cleanText(body.nickname);
  const content = cleanText(body.content);
  if (textLength(nickname) < 1 || textLength(nickname) > 30) {
    throw new Error('INVALID_NICKNAME');
  }
  if (textLength(content) < 1 || textLength(content) > 1000) {
    throw new Error('INVALID_CONTENT');
  }
  const links = content.match(/(?:https?:\/\/|www\.)/gi) || [];
  if (links.length > 2) throw new Error('TOO_MANY_LINKS');
  return { nickname, content };
}

function ipHash(req, salt, action) {
  const forwarded = req.headers['x-forwarded-for'];
  const source = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  const ip = source?.split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
  return createHmac('sha256', salt).update(`${action}:${ip}`).digest('hex');
}

async function checkRateLimit(req, action, windowSeconds, limit) {
  const { salt } = config();
  const { data } = await supabase('rpc/blog_hit_rate_limit', {
    method: 'POST',
    body: {
      p_key: ipHash(req, salt, action),
      p_window_seconds: windowSeconds,
      p_limit: limit,
    },
  });
  return data === true;
}

async function getInteractions(req, res) {
  const post = Array.isArray(req.query.post) ? req.query.post[0] : req.query.post;
  const visitor = Array.isArray(req.query.visitor) ? req.query.visitor[0] : req.query.visitor;
  if (!isPostSlug(post)) return respond(res, 400, { error: 'Invalid post.' });

  const commentsPath = `blog_comments?select=id,parent_id,nickname,content,created_at&post_slug=eq.${encodeURIComponent(post)}&status=eq.published&order=created_at.asc`;
  const likesPath = `blog_post_likes?select=visitor_id&post_slug=eq.${encodeURIComponent(post)}&limit=0`;

  const [commentsResult, likesResult, likedResult] = await Promise.all([
    supabase(commentsPath),
    supabase(likesPath, { method: 'HEAD', prefer: 'count=exact' }),
    isUuid(visitor)
      ? supabase(`blog_post_likes?select=visitor_id&post_slug=eq.${encodeURIComponent(post)}&visitor_id=eq.${visitor}&limit=1`)
      : Promise.resolve({ data: [] }),
  ]);

  const range = likesResult.response.headers.get('content-range');
  const likes = Number(range?.split('/')[1] || 0);
  return respond(res, 200, {
    likes,
    liked: likedResult.data.length > 0,
    comments: commentsResult.data,
  });
}

async function recordView(req, res, body) {
  if (!isPostSlug(body.post)) return respond(res, 400, { error: 'Invalid view request.' });

  // Allow normal reading and refreshes while limiting deliberate inflation.
  if (!(await checkRateLimit(req, `view:${body.post}`, 600, 10))) {
    return respond(res, 429, { error: 'Too many views. Please try again later.' }, { 'Retry-After': '600' });
  }

  const { data } = await supabase('rpc/blog_increment_post_view', {
    method: 'POST',
    body: { p_post_slug: body.post },
  });
  return respond(res, 200, { views: Number(data) });
}

async function toggleLike(req, res, body) {
  if (!isPostSlug(body.post) || !isUuid(body.visitor)) {
    return respond(res, 400, { error: 'Invalid like request.' });
  }
  if (!(await checkRateLimit(req, 'like', 600, 40))) {
    return respond(res, 429, { error: 'Too many attempts. Please try again later.' }, { 'Retry-After': '600' });
  }
  const { data } = await supabase('rpc/blog_toggle_like', {
    method: 'POST',
    body: { p_post_slug: body.post, p_visitor_id: body.visitor },
  });
  const result = Array.isArray(data) ? data[0] : data;
  return respond(res, 200, { liked: result.liked, likes: Number(result.likes) });
}

async function addComment(req, res, body) {
  if (!isPostSlug(body.post)) return respond(res, 400, { error: 'Invalid post.' });

  // The hidden website field is intentionally never rendered as a visible input.
  // Bots get a generic success response, but nothing is written to the database.
  if (cleanText(body.website)) return respond(res, 201, { ok: true });

  let normalized;
  try {
    normalized = normalizeComment(body);
  } catch (error) {
    const messages = {
      INVALID_NICKNAME: 'Please enter a nickname of up to 30 characters.',
      INVALID_CONTENT: 'Please enter a comment of up to 1,000 characters.',
      TOO_MANY_LINKS: 'Please use no more than two links in a comment.',
    };
    return respond(res, 400, { error: messages[error.message] || 'Invalid comment.' });
  }

  if (!(await checkRateLimit(req, 'comment', 600, 5))) {
    return respond(res, 429, { error: 'Comments are coming too quickly. Please try again in ten minutes.' }, { 'Retry-After': '600' });
  }

  let parentId = null;
  if (body.parentId !== undefined && body.parentId !== null && body.parentId !== '') {
    if (!isUuid(body.parentId)) return respond(res, 400, { error: 'Invalid reply target.' });
    const { data: parents } = await supabase(
      `blog_comments?select=id&post_slug=eq.${encodeURIComponent(body.post)}&id=eq.${body.parentId}&status=eq.published&parent_id=is.null&limit=1`,
    );
    if (parents.length !== 1) return respond(res, 400, { error: 'The comment being replied to no longer exists.' });
    parentId = body.parentId;
  }

  const { data } = await supabase('blog_comments', {
    method: 'POST',
    prefer: 'return=representation',
    body: {
      post_slug: body.post,
      parent_id: parentId,
      nickname: normalized.nickname,
      content: normalized.content,
    },
  });
  return respond(res, 201, { comment: Array.isArray(data) ? data[0] : data });
}

export default async function handler(req, res) {
  try {
    if (req.method === 'GET') return await getInteractions(req, res);
    if (req.method !== 'POST') {
      return respond(res, 405, { error: 'Method not allowed.' }, { Allow: 'GET, POST' });
    }
    if (!sameOrigin(req)) return respond(res, 403, { error: 'Cross-origin requests are not allowed.' });

    const body = parseBody(req);
    if (body.action === 'view') return await recordView(req, res, body);
    if (body.action === 'toggleLike') return await toggleLike(req, res, body);
    if (body.action === 'comment') return await addComment(req, res, body);
    return respond(res, 400, { error: 'Unknown action.' });
  } catch (error) {
    if (error.message === 'NOT_CONFIGURED') {
      return respond(res, 503, { error: 'Interactions are temporarily unavailable.' });
    }
    if (error.message === 'PAYLOAD_TOO_LARGE') return respond(res, 413, { error: 'Request is too large.' });
    if (error instanceof SyntaxError || error.message === 'INVALID_BODY') {
      return respond(res, 400, { error: 'Invalid JSON body.' });
    }
    console.error('Blog interaction API failed:', error.message);
    return respond(res, 502, { error: 'Could not save your interaction. Please try again.' });
  }
}

export { cleanText, isPostSlug, isUuid, normalizeComment };
