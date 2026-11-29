import express from 'express';
import { createServer } from 'node:http';
import { WebSocketServer } from 'ws';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import {
  createGroup,
  getGroupMeta,
  getGroupFestivalSlug,
  joinGroup,
  listMembers,
  setVote,
  getMyVotes,
  getAllVotes,
  updateGroupName,
  updateMemberDisplayName,
  removeMember,
  deleteEvent,
  listUserSets,
  addUserSet,
  removeUserSet,
  getVisibleVotes,
  checkIn,
  undoCheckIn,
} from './groups.js';
import { recordRequestVisit } from './visits.js';
import { photoStore, MAX_PHOTO_BYTES } from './photos.js';
import { userSetId } from '../shared/festival.js';
import { adminRouter } from './admin.js';
import { getFestival, listFestivals, DEFAULT_FESTIVAL_SLUG } from '../shared/festivals/index.js';
import { parsePath, canonicalRedirect, isGroupPath } from '../shared/routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.PORT) || 8080;

const app = express();
// Trust the full X-Forwarded-For chain (needed for req.ip fallback in local dev).
app.set('trust proxy', true);
app.use(express.json({ limit: '32kb' }));

// Fly.io sets Fly-Client-IP to the real end-user IP before the request reaches
// the app machine, so prefer that over req.ip (which can resolve to a Fly infra IP).
function clientIp(req) {
  return req.headers['fly-client-ip'] || req.ip;
}

// ─── WebSocket rooms ──────────────────────────────────────────────────────────
// groupId → Set<WebSocket>. Single-process so no pub/sub needed.
const rooms = new Map();

function joinRoom(groupId, ws) {
  if (!rooms.has(groupId)) rooms.set(groupId, new Set());
  rooms.get(groupId).add(ws);
}

function leaveRoom(groupId, ws) {
  const room = rooms.get(groupId);
  if (!room) return;
  room.delete(ws);
  if (room.size === 0) rooms.delete(groupId);
}

// Group-wide votes always go out through getVisibleVotes, which blanks them
// for a secretVotes event (see groups.js).
const visibleVotes = getVisibleVotes;

function broadcastVotes(groupId) {
  const room = rooms.get(groupId);
  if (!room || room.size === 0) return;
  const meta = getGroupMeta(groupId);
  const payload = JSON.stringify({
    type: 'votes',
    groupName: meta?.name,
    ...visibleVotes(groupId),
  });
  for (const ws of room) {
    if (ws.readyState === 1 /* OPEN */) ws.send(payload);
  }
}

// ─── HTTP + WS server ─────────────────────────────────────────────────────────
const httpServer = createServer(app);
const wss = new WebSocketServer({ server: httpServer, path: '/ws' });

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://localhost`);
  const groupId = url.searchParams.get('group');
  if (!groupId) return ws.close(1008, 'missing group');

  const festival = getFestival(getGroupFestivalSlug(groupId));
  if (!festival) return ws.close(1008, 'unknown group');
  if (!festival.websocketsEnabled) return ws.close(1008, 'live sync disabled');

  joinRoom(groupId, ws);

  // Send current votes immediately on connect so new joiners are in sync.
  try {
    const meta = getGroupMeta(groupId);
    if (meta) ws.send(JSON.stringify({ type: 'votes', ...visibleVotes(groupId) }));
  } catch { /* ignore */ }

  ws.on('close', () => leaveRoom(groupId, ws));
  ws.on('error', () => ws.close());
});

// ─── API routes ───────────────────────────────────────────────────────────────
app.get('/healthz', (_req, res) => res.send('ok'));

// Defaults to the festival `/` serves, so existing callers keep working;
// `?festival=<slug>` selects another.
app.get('/api/schedule', (req, res) => {
  const festival = getFestival(req.query.festival ?? DEFAULT_FESTIVAL_SLUG);
  if (!festival) return res.status(404).json({ error: 'unknown_festival' });
  res.json({
    festival: { slug: festival.slug, name: festival.name },
    stages: festival.STAGES,
    days: festival.DAYS,
    schedule: festival.SCHEDULE,
  });
});

app.post('/api/groups', (req, res) => {
  try {
    const meta = createGroup({
      groupName: req.body?.groupName,
      festivalSlug: req.body?.festivalSlug,
      dates: req.body?.dates,
      creatorIp: clientIp(req),
    });
    if (meta.error === 'rate_limited') return res.status(429).json(meta);
    if (meta.error) return res.status(400).json(meta);
    res.json(meta);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/groups/:groupId', (req, res) => {
  const meta = getGroupMeta(req.params.groupId);
  if (!meta) return res.status(404).json({ error: 'group_not_found' });
  const members = listMembers(req.params.groupId);
  res.json({ ...meta, members });
});

// Deleting a guest-made all-day event: only its creator, who proves it with
// the secret createGroup gave them (see deleteEvent in groups.js).
app.delete('/api/groups/:groupId', (req, res) => {
  const result = deleteEvent(req.params.groupId, req.body?.creatorToken);
  if (result.error === 'group_not_found') return res.status(404).json(result);
  if (result.error) return res.status(403).json(result);
  res.json(result);
});

app.patch('/api/groups/:groupId', (req, res) => {
  const result = updateGroupName(req.params.groupId, req.body?.name);
  if (result.error) return res.status(400).json(result);
  broadcastVotes(req.params.groupId);
  res.json(result);
});

app.post('/api/groups/:groupId/join', (req, res) => {
  const result = joinGroup(req.params.groupId, req.body?.displayName, clientIp(req));
  if (result.error === 'rate_limited') return res.status(429).json(result);
  if (result.error) return res.status(400).json(result);
  // Broadcast updated member list to group
  broadcastVotes(req.params.groupId);
  res.json(result);
});

app.patch('/api/groups/:groupId/members/:memberKey', (req, res) => {
  const result = updateMemberDisplayName(req.params.groupId, req.params.memberKey, req.body?.displayName);
  if (result.error) return res.status(400).json(result);
  broadcastVotes(req.params.groupId);
  res.json(result);
});

app.delete('/api/groups/:groupId/members/:memberKey', (req, res) => {
  const result = removeMember(req.params.groupId, req.params.memberKey);
  if (result.error) return res.status(400).json(result);
  broadcastVotes(req.params.groupId);
  res.json(result);
});

app.get('/api/groups/:groupId/votes', (req, res) => {
  const meta = getGroupMeta(req.params.groupId);
  if (!meta) return res.status(404).json({ error: 'group_not_found' });
  res.json(visibleVotes(req.params.groupId));
});

app.get('/api/groups/:groupId/votes/:memberKey', (req, res) => {
  const meta = getGroupMeta(req.params.groupId);
  if (!meta) return res.status(404).json({ error: 'group_not_found' });
  res.json({ votes: getMyVotes(req.params.groupId, req.params.memberKey) });
});

app.post('/api/groups/:groupId/votes/:memberKey', (req, res) => {
  const { artistId, score } = req.body || {};
  const result = setVote(req.params.groupId, req.params.memberKey, artistId, score);
  if (result.error === 'group_not_found') return res.status(404).json(result);
  if (result.error) return res.status(400).json(result);
  // Push live vote update to everyone in the group
  broadcastVotes(req.params.groupId);
  res.json(result);
});

// ─── Check-ins ────────────────────────────────────────────────────────────────
// A member says they made it to a set (checkInOpenFor in shared/festival.js).
// Everyone's check-ins ride along in the votes payload, so the group sees
// them arrive live.
app.post('/api/groups/:groupId/check-ins/:memberKey', (req, res) => {
  const result = checkIn(req.params.groupId, req.params.memberKey, req.body?.setId);
  if (result.error === 'group_not_found') return res.status(404).json(result);
  if (result.error) return res.status(400).json(result);
  broadcastVotes(req.params.groupId);
  res.json({ ...result, checkIns: visibleVotes(req.params.groupId).checkIns });
});

app.delete('/api/groups/:groupId/check-ins/:memberKey', (req, res) => {
  const result = undoCheckIn(req.params.groupId, req.params.memberKey, req.body?.setId);
  if (result.error === 'group_not_found') return res.status(404).json(result);
  if (result.error) return res.status(400).json(result);
  broadcastVotes(req.params.groupId);
  res.json({ ...result, checkIns: visibleVotes(req.params.groupId).checkIns });
});

// ─── Guest-entered sets (userSets events, e.g. cocktails at a party) ─────────
// The list is public and carries no votes; adding needs a member of a group
// on that festival, and only the guest who entered a set can withdraw it.
app.get('/api/festivals/:slug/user-sets', (req, res) => {
  const festival = getFestival(req.params.slug);
  if (!festival?.userSets) return res.status(404).json({ error: 'unknown_festival' });
  res.json({ sets: listUserSets(festival.slug) });
});

app.post('/api/groups/:groupId/user-sets', (req, res) => {
  const result = addUserSet(req.params.groupId, req.body?.memberKey, req.body?.artist);
  if (result.error === 'group_not_found') return res.status(404).json(result);
  if (result.error) return res.status(400).json(result);
  res.json(result);
});

app.delete('/api/groups/:groupId/user-sets/:setId', (req, res) => {
  const slug = getGroupFestivalSlug(req.params.groupId);
  if (!slug) return res.status(404).json({ error: 'group_not_found' });
  const result = removeUserSet(slug, req.params.setId, {
    groupId: req.params.groupId, memberKey: req.body?.memberKey,
  });
  if (result.error === 'set_not_found') return res.status(404).json(result);
  if (result.error === 'not_yours') return res.status(403).json(result);
  if (result.error) return res.status(400).json(result);
  const festival = getFestival(slug);
  photoStore.removePhotosForSet(festival.slug, userSetId(festival.slug, festival.days[0].id, req.params.setId));
  // Votes on it are gone; push the change to anyone listening.
  broadcastVotes(req.params.groupId);
  res.json(result);
});

// ─── Set photos (photos: true events, e.g. Lucky 13's cocktails) ────────────
// Upload is the raw image as the request body — the client has already
// shrunk it — from a member of a group on that festival. Only that group's
// members can list a set's photos; an image itself is fetched by its
// unguessable id, which only that list hands out.
app.post(
  '/api/groups/:groupId/sets/:setId/photos',
  express.raw({ type: () => true, limit: MAX_PHOTO_BYTES }),
  (req, res) => {
    const result = photoStore.addPhoto(req.params.groupId, String(req.query.memberKey ?? ''), req.params.setId, req.body);
    if (result.error === 'group_not_found') return res.status(404).json(result);
    if (result.error === 'too_large') return res.status(413).json(result);
    if (result.error) return res.status(400).json(result);
    res.json({ photo: { ...result.photo, url: `/api/photos/${result.photo.id}` } });
  },
);

app.delete('/api/groups/:groupId/sets/:setId/photos', (req, res) => {
  const result = photoStore.removeMyPhoto(req.params.groupId, String(req.query.memberKey ?? ''), req.params.setId);
  if (result.error) return res.status(404).json(result);
  res.json(result);
});

// Your own crew's photos of a set only — see listGroupPhotos in photos.js.
app.get('/api/groups/:groupId/sets/:setId/photos', (req, res) => {
  const result = photoStore.listGroupPhotos(req.params.groupId, String(req.query.memberKey ?? ''), req.params.setId);
  if (result.error === 'group_not_found') return res.status(404).json(result);
  if (result.error) return res.status(403).json(result);
  res.json({ photos: result.photos.map((p) => ({ ...p, url: `/api/photos/${p.id}` })) });
});

app.get('/api/photos/:id', (req, res) => {
  const file = photoStore.getPhotoFile(req.params.id);
  if (!file) return res.status(404).end();
  // A photo never changes once uploaded; its id is its version.
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.type(file.mime).sendFile(file.path);
});

// ─── Admin ────────────────────────────────────────────────────────────────────
app.use('/admin', adminRouter);

// ─── Static / SPA ─────────────────────────────────────────────────────────────
const distDir = path.join(ROOT, 'dist');

if (fs.existsSync(distDir)) {
  // index:false so `/` falls through to the route handler below — otherwise
  // static serves dist/index.html without the visit being recorded.
  // redirect:false because dist now holds a directory per festival, and
  // serve-static would otherwise bounce /outside-lands-2026 to a trailing
  // slash before our router ever sees it.
  app.use(express.static(distDir, {
    index: false,
    redirect: false,
    setHeaders(res, filePath) {
      // sw.js must always be revalidated — a stale cached copy of the
      // Service Worker script itself would silently block every future
      // update (see scripts/build-sw.js).
      if (filePath.endsWith(`${path.sep}sw.js`)) {
        res.setHeader('Cache-Control', 'no-cache');
      } else if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        // Content-hashed filenames: a cache hit is always byte-identical to
        // what a re-fetch would return.
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    },
  }));

  /*
   * Two cached variants per festival, read once at boot from the pages
   * build-pages.js generated:
   *   festivalHtml — that festival's page, indexable
   *   groupHtml    — the same page marked noindex, for a crew's private URL,
   *                  which would otherwise duplicate the festival page
   */
  const readPage = (slug) => {
    const file = slug
      ? path.join(distDir, slug, 'index.html')
      : path.join(distDir, 'index.html');
    return fs.readFileSync(fs.existsSync(file) ? file : path.join(distDir, 'index.html'), 'utf8');
  };

  const noindex = (html) => html
    .replace('<meta name="robots" content="index, follow" />',
             '<meta name="robots" content="noindex, follow" />');

  const pages = new Map(); // slug -> { festivalHtml, groupHtml }
  for (const festival of listFestivals()) {
    const html = readPage(festival.slug);
    pages.set(festival.slug, { festivalHtml: html, groupHtml: noindex(html) });
  }
  // dist/index.html is the landing page; for an unknown path it doubles as
  // the SPA shell, noindexed.
  const homeHtml = readPage(null);
  const fallbackHtml = homeHtml;

  app.get(/^(?!\/api\/|\/healthz).*/, (req, res) => {
    const parsed = parsePath(req.path);
    const target = canonicalRedirect(parsed, { lookupFestival: getGroupFestivalSlug });

    if (target) {
      const qs = req.originalUrl.slice(req.path.length); // keep ?utm=… intact
      // Aliases and legacy group links are permanently relocated.
      return res.redirect(301, target + qs);
    }

    // Where this visitor came from. Recorded after the redirect above so a
    // 301 and the request that follows it aren't counted as two arrivals.
    //
    // Purely a side effect: it reads request headers and writes one row. It
    // injects nothing, so the boot-time `pages` cache and the noindex variant
    // both stay exactly as built.
    recordRequestVisit(req, parsed);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');

    // `/` is the landing page — every festival, with a search box.
    if (parsed.kind === 'home') return res.send(homeHtml);
    const page = pages.get(parsed.canonicalSlug);
    // An unlisted event (a private party) is never indexed, even its own page.
    if (parsed.kind === 'festival') {
      return res.send(getFestival(parsed.canonicalSlug)?.unlisted ? page.groupHtml : page.festivalHtml);
    }
    if (parsed.kind === 'group') return res.send(page.groupHtml);
    // A legacy code whose group is gone, or an unrecognised path: the SPA
    // handles it, and it should not be indexed under any festival.
    return res.send(noindex(fallbackHtml));
  });
} else if (process.env.NODE_ENV === 'production') {
  console.warn('[server] dist/ not found; did you run `npm run build`?');
}

httpServer.listen(PORT, () => {
  console.log(`[server] listening on http://localhost:${PORT}`);
});
