const {
  DecoyBlog,
  User,
  BlogComment,
  BlogNotification,
} = require('../models');
const fcmService = require('../services/fcmService');
const pushTargets = require('../services/pushTargets');
const privacyService = require('../services/privacyService');

// Daily prompt master repository (Matches Screenshots 1 & 5)
const DAILY_PROMPTS = [
  "What's one thing you've been keeping to yourself lately?",
  "What is a small win from this week you haven't celebrated yet?",
  "Write about a conversation that changed your perspective.",
  "What are you most grateful for at this exact moment?",
  "Describe a place where you feel completely at ease.",
];

const DEFAULT_PUBLIC_BLOG_URL =
  'https://safeblog-be.wearepartnerha.workers.dev';

const firstHeaderValue = (value) => {
  if (Array.isArray(value)) return String(value[0] || '').trim();
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim();
};

/**
 * Base URL used for shareable profile links.
 *
 * Prefer an explicit PUBLIC_BLOG_URL. Otherwise use the host that actually
 * served this request, so every deployment (workers.dev, custom domain,
 * localhost) produces its own real, working link instead of a hard-coded
 * third-party domain.
 */
const resolvePublicBaseUrl = (req) => {
  const configured = String(process.env.PUBLIC_BLOG_URL || '').trim();
  if (configured) return configured.replace(/\/+$/, '');

  const headers = req?.headers || {};
  const host =
    firstHeaderValue(headers['x-forwarded-host']) ||
    firstHeaderValue(headers.host) ||
    (typeof req?.get === 'function' ? req.get('host') : '') ||
    '';
  if (host) {
    const proto =
      firstHeaderValue(headers['x-forwarded-proto']) ||
      req?.protocol ||
      'https';
    return `${proto}://${host}`.replace(/\/+$/, '');
  }

  return DEFAULT_PUBLIC_BLOG_URL;
};

exports.resolvePublicBaseUrl = resolvePublicBaseUrl;

// HTML helpers for the public profile page (GET /u/:username)
const HTML_ESCAPES = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHtml = (value) =>
  String(value == null ? '' : value).replace(
    /[&<>"']/g,
    (char) => HTML_ESCAPES[char]
  );

const excerpt = (text, maxLength = 600) => {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  return clean.length > maxLength
    ? `${clean.slice(0, maxLength).trimEnd()}…`
    : clean;
};

const formatProfileDate = (value) => {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
};

const safeAvatarUrl = (value) => {
  const url = String(value || '').trim();
  if (/^https?:\/\//i.test(url) || /^data:image\//i.test(url)) return url;
  return '';
};

const renderPublicProfileNotFound = (username) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Profile not found · Safe Blog</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;background:#faf7f1;color:#2c2724;font-family:Georgia,'Times New Roman',serif}
    main{text-align:center;padding:40px 24px}
    h1{margin:0 0 10px;font-size:28px}
    p{margin:0;color:#7a716b;font-family:system-ui,sans-serif;font-size:14px}
  </style>
</head>
<body>
  <main>
    <h1>Profile not found</h1>
    <p>@${escapeHtml(username)} does not exist on Safe Blog.</p>
  </main>
</body>
</html>`;

const renderPublicProfilePage = ({ user, posts, baseUrl, totalStories }) => {
  const username = user.username;
  const displayName = user.displayName || username;
  const bio =
    user.bio || 'Daily thoughts, stories and reflections on Safe Blog.';
  const emojiStatus = user.emojiStatus || '';
  const initials = String(displayName).trim().slice(0, 2).toUpperCase();
  const avatarUrl = safeAvatarUrl(user.avatarUrl);
  const profileUrl = `${baseUrl}/u/${encodeURIComponent(username)}`;
  const followersCount = user.followers?.length || 0;
  const followingCount = user.following?.length || 0;

  const avatar = avatarUrl
    ? `<img class="avatar" src="${escapeHtml(avatarUrl)}" alt="${escapeHtml(
        displayName
      )}">`
    : `<div class="avatar avatar-initials" aria-hidden="true">${escapeHtml(
        initials
      )}</div>`;

  const storyCards = posts.length
    ? posts
        .map(
          (post) => `<article class="story">
        <div class="story-meta">
          <span class="mood">${escapeHtml(post.mood || 'Reflective')}</span>
          <time datetime="${escapeHtml(
            post.createdAt ? new Date(post.createdAt).toISOString() : ''
          )}">${escapeHtml(formatProfileDate(post.createdAt))}</time>
        </div>
        <h3>${escapeHtml(post.title || 'Untitled')}</h3>
        <p>${escapeHtml(excerpt(post.content))}</p>
      </article>`
        )
        .join('\n')
    : '<p class="empty">No public stories yet.</p>';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${escapeHtml(displayName)} (@${escapeHtml(username)}) · Safe Blog</title>
  <meta name="description" content="${escapeHtml(excerpt(bio, 160))}">
  <meta property="og:type" content="profile">
  <meta property="og:title" content="${escapeHtml(displayName)} (@${escapeHtml(
    username
  )})">
  <meta property="og:description" content="${escapeHtml(excerpt(bio, 160))}">
  <meta property="og:url" content="${escapeHtml(profileUrl)}">
  <link rel="canonical" href="${escapeHtml(profileUrl)}">
  <style>
    :root{color-scheme:light;--paper:#faf7f1;--ink:#2c2724;--muted:#7a716b;--gold:#b8882a;--line:#e9e1d4;--card:#fffdf9}
    *{box-sizing:border-box}
    body{margin:0;background:var(--paper);color:var(--ink);font-family:Georgia,'Times New Roman',serif}
    .wrap{width:min(680px,100%);margin:0 auto;padding:40px 20px 64px}
    .profile{text-align:center;padding:8px 0 28px;border-bottom:1px solid var(--line)}
    .avatar{width:96px;height:96px;border-radius:50%;object-fit:cover;display:inline-grid;place-items:center;box-shadow:0 8px 24px rgba(89,62,16,.16)}
    .avatar-initials{background:linear-gradient(135deg,#d7b25b,#a87b1f);color:#fff;font-family:system-ui,sans-serif;font-size:32px;font-weight:700;letter-spacing:.5px}
    h1{margin:16px 0 4px;font-size:30px;line-height:1.2}
    .handle{margin:0;color:var(--gold);font-family:system-ui,sans-serif;font-size:14px;font-weight:600}
    .bio{margin:14px auto 0;max-width:480px;color:var(--muted);font-family:system-ui,sans-serif;font-size:15px;line-height:1.6;white-space:pre-line}
    .stats{display:flex;justify-content:center;gap:34px;margin-top:22px}
    .stat strong{display:block;font-family:system-ui,sans-serif;font-size:19px}
    .stat span{display:block;margin-top:2px;color:var(--muted);font-family:system-ui,sans-serif;font-size:12px;text-transform:uppercase;letter-spacing:.08em}
    h2{margin:34px 0 16px;font-size:13px;font-family:system-ui,sans-serif;text-transform:uppercase;letter-spacing:.14em;color:var(--muted)}
    .story{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px 20px;margin-bottom:14px}
    .story-meta{display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:10px;font-family:system-ui,sans-serif;font-size:12px;color:var(--muted)}
    .mood{background:#f4ead4;color:#8a651c;border-radius:999px;padding:4px 10px;font-weight:600}
    .story h3{margin:0 0 8px;font-size:20px;line-height:1.3}
    .story p{margin:0;color:#57504a;font-family:system-ui,sans-serif;font-size:14px;line-height:1.65}
    .empty{color:var(--muted);font-family:system-ui,sans-serif;font-size:14px}
    footer{margin-top:40px;text-align:center;color:var(--muted);font-family:system-ui,sans-serif;font-size:12px}
  </style>
</head>
<body>
  <main class="wrap">
    <header class="profile">
      ${avatar}
      <h1>${escapeHtml(displayName)}${emojiStatus ? ` ${escapeHtml(emojiStatus)}` : ''}</h1>
      <p class="handle">@${escapeHtml(username)}</p>
      <p class="bio">${escapeHtml(bio)}</p>
      <div class="stats">
        <div class="stat"><strong>${followersCount}</strong><span>Followers</span></div>
        <div class="stat"><strong>${followingCount}</strong><span>Following</span></div>
        <div class="stat"><strong>${totalStories}</strong><span>Stories</span></div>
      </div>
    </header>
    <section>
      <h2>Public stories</h2>
      ${storyCards}
    </section>
    <footer>Safe Blog · ${escapeHtml(username)}</footer>
  </main>
</body>
</html>`;
};

const MAX_TZ_OFFSET_MINUTES = 840; // UTC+14
const DAY_MS = 24 * 60 * 60 * 1000;

const clampTzOffset = (raw) => {
  const value = Number(raw);
  if (!Number.isFinite(value)) return 0;
  return Math.max(-MAX_TZ_OFFSET_MINUTES, Math.min(MAX_TZ_OFFSET_MINUTES, value));
};

const getTzOffset = (req) =>
  clampTzOffset(req.query?.tzOffset ?? req.body?.tzOffset ?? 0);

// A calendar day in the user's local timezone, expressed as YYYY-MM-DD.
const localDateKey = (date, tzOffset = 0) =>
  new Date(new Date(date).getTime() + tzOffset * 60 * 1000)
    .toISOString()
    .slice(0, 10);

const startOfLocalDay = (date, tzOffset = 0) => {
  const shifted = new Date(new Date(date).getTime() + tzOffset * 60 * 1000);
  const utcMidnight = Date.UTC(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth(),
    shifted.getUTCDate()
  );
  return new Date(utcMidnight - tzOffset * 60 * 1000);
};

const effectiveStreak = (user, tzOffset = 0) => {
  if (!user) return 0;
  const streak = Number(user.streakCount) || 0;
  if (!user.lastActiveDate) return 0;

  const todayKey = localDateKey(new Date(), tzOffset);
  const yesterdayKey = localDateKey(new Date(Date.now() - DAY_MS), tzOffset);
  const lastKey = localDateKey(user.lastActiveDate, tzOffset);

  if (lastKey === todayKey || lastKey === yesterdayKey) return streak;
  return 0;
};

const bumpStreak = async (userId, tzOffset = 0) => {
  const user = await User.findById(userId);
  if (!user) return;

  const now = new Date();
  const todayKey = localDateKey(now, tzOffset);
  const lastKey = user.lastActiveDate
    ? localDateKey(user.lastActiveDate, tzOffset)
    : null;

  if (lastKey === todayKey) return;

  const yesterdayKey = localDateKey(new Date(now.getTime() - DAY_MS), tzOffset);
  user.streakCount =
    lastKey === yesterdayKey ? (user.streakCount || 0) + 1 : 1;
  user.lastActiveDate = now;
  await user.save();
};

const escapeRegex = (value) =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const dailyPromptFor = (now, tzOffset = 0) => {
  const shiftedNow = new Date(now.getTime() + tzOffset * 60 * 1000);
  const dayOfYear = Math.floor(
    (shiftedNow.getTime() - Date.UTC(shiftedNow.getUTCFullYear(), 0, 0)) /
      DAY_MS
  );
  return DAILY_PROMPTS[dayOfYear % DAILY_PROMPTS.length];
};

/**
 * Adds viewer-specific flags and strips internal like/bookmark id arrays so
 * public API responses stay small and safe.
 */
const decorateBlogs = (blogs, viewerId) => {
  const viewer = viewerId ? viewerId.toString() : null;

  return (blogs || []).map((blog) => {
    const obj =
      typeof blog.toObject === 'function'
        ? blog.toObject({ virtuals: true })
        : { ...blog };

    const rawAuthor = obj.userId;
    const authorId =
      rawAuthor && rawAuthor._id
        ? rawAuthor._id.toString()
        : rawAuthor
          ? rawAuthor.toString()
          : '';

    const likes = Array.isArray(obj.likes) ? obj.likes : [];
    const bookmarks = Array.isArray(obj.bookmarks) ? obj.bookmarks : [];

    obj.authorId = authorId;
    obj.isOwn = viewer ? authorId === viewer : false;
    obj.isLikedByMe = viewer
      ? likes.some((id) => id.toString() === viewer)
      : false;
    obj.isBookmarkedByMe = viewer
      ? bookmarks.some((id) => id.toString() === viewer)
      : false;
    // Seeded community posts carry a social-proof baseline in likesCount;
    // real likes are appended to the array, so keep whichever is higher.
    obj.likesCount = Math.max(Number(obj.likesCount) || 0, likes.length);
    obj.bookmarksCount = bookmarks.length;
    obj.commentsCount = Number(obj.commentsCount) || 0;

    // Never expose the full lists of user ids.
    delete obj.likes;
    delete obj.bookmarks;

    return obj;
  });
};

const upsertNotification = async ({
  userId,
  actorId,
  type,
  blogId = null,
  commentId = null,
  commentText = '',
}) => {
  if (!userId || !actorId) return null;
  if (userId.toString() === actorId.toString()) return null;

  const query = {
    userId,
    actorId,
    type,
    blogId: blogId || null,
  };
  if (type === 'comment' && commentId) query.commentId = commentId;

  try {
    let notification = await BlogNotification.findOne(query);
    if (notification) {
      notification.isRead = false;
      if (commentText) notification.commentText = commentText.slice(0, 300);
      await notification.save();
      return notification;
    }

    notification = await BlogNotification.create({
      userId,
      actorId,
      type,
      blogId: blogId || null,
      commentId: commentId || null,
      commentText: (commentText || '').slice(0, 300),
    });
    return notification;
  } catch (error) {
    console.error('[BlogController] notification error:', error.message);
    return null;
  }
};

/**
 * When a writer publishes a new public story, notify every follower two ways:
 *   1. An in-app Activity notification (bell), and
 *   2. A best-effort device push so it reaches them in the system tray.
 * Self-notifications are skipped inside [upsertNotification].
 */
const notifyFollowersOfNewPost = async (authorId, blogId, req) => {
  if (!authorId || !blogId) return;
  try {
    const author = await User.findById(authorId).select(
      'followers username displayName'
    );
    const followers = author?.followers || [];
    if (followers.length === 0) return;

    // 1. In-app Activity notifications (bell).
    await Promise.all(
      followers.map((followerId) =>
        upsertNotification({
          userId: followerId,
          actorId: authorId,
          type: 'new_post',
          blogId,
        })
      )
    );

    // 2. Best-effort device push. Runs in the background (req.waitUntil on
    // serverless) so it never delays the author's publish response.
    const pushTask = (async () => {
      try {
        const [blog, followerDocs] = await Promise.all([
          DecoyBlog.findById(blogId).select('title'),
          User.find({
            _id: { $in: followers },
            fcmToken: { $ne: null },
          }).select('fcmToken'),
        ]);
        if (!blog || followerDocs.length === 0) return;

        const authorName =
          author.displayName || author.username || 'A writer you follow';
        // A follower may be signed in on several devices; every device gets
        // the story push.
        const followersWithToken = followerDocs.filter((doc) => doc.fcmToken);
        const tokensByUser = await pushTargets.tokensByUser(
          followerDocs.map((doc) => doc._id),
          followersWithToken
        );
        await Promise.all(
          followerDocs.map((doc) => {
            const tokens = tokensByUser.get(String(doc._id)) || [];
            return Promise.all(
              tokens.map((token) =>
                fcmService
                  .sendBlogPostNotification(token, {
                    blogId,
                    authorName,
                    blogTitle: blog.title,
                    toUserId: doc._id,
                  })
                  .catch(() => {})
              )
            );
          })
        );
      } catch (pushError) {
        console.error(
          '[BlogController] follower push error:',
          pushError.message
        );
      }
    })();

    if (req && typeof req.waitUntil === 'function') {
      req.waitUntil(pushTask);
    } else {
      await pushTask;
    }
  } catch (error) {
    console.error(
      '[BlogController] notifyFollowersOfNewPost error:',
      error.message
    );
  }
};

// Reused by the scheduler so a scheduled publish bumps streak and notifies
// followers exactly like a normal in-app publish.
exports.bumpStreak = bumpStreak;
exports.notifyFollowersOfNewPost = notifyFollowersOfNewPost;
exports.clampTzOffset = clampTzOffset;

const canViewBlog = (blog, viewerId) => {
  if (!blog) return false;
  if (blog.isPublic && !blog.isDraft) return true;
  if (!viewerId) return false;
  const ownerId =
    blog.userId && blog.userId._id ? blog.userId._id : blog.userId;
  return ownerId && ownerId.toString() === viewerId.toString();
};

/**
 * Backward-compatible Phase 1 daily prompt endpoint.
 * GET /api/blogs/prompts/today
 */
exports.getLegacyTodayPrompt = async (req, res) => {
  try {
    const now = new Date();
    const tzOffset = getTzOffset(req);
    const activeWriterIds = await DecoyBlog.distinct('userId', {
      isPublic: true,
      isDraft: false,
      createdAt: { $gte: new Date(now.getTime() - 7 * DAY_MS) },
    });

    res.status(200).json({
      prompt: dailyPromptFor(now, tzOffset),
      date: localDateKey(now, tzOffset),
      activeWritersCount: activeWriterIds.length,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get Today Tab Data (Screenshots 1 & 5)
 * GET /api/blogs/today
 */
exports.getTodayData = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const tzOffset = getTzOffset(req);
    const now = new Date();
    const todayKey = localDateKey(now, tzOffset);

    // Deterministic daily prompt based on the user's local day of the year.
    const promptText = dailyPromptFor(now, tzOffset);
    const shiftedNow = new Date(now.getTime() + tzOffset * 60 * 1000);

    const last7Days = [];
    const dayNames = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

    let userStreak = 0;
    let todayEntries = [];

    if (userId) {
      const user = await User.findById(userId);
      userStreak = effectiveStreak(user, tzOffset);

      const startToday = startOfLocalDay(now, tzOffset);
      const sevenDaysAgo = new Date(startToday.getTime() - 6 * DAY_MS);

      const recentEntries = await DecoyBlog.find({
        userId,
        createdAt: { $gte: sevenDaysAgo },
      }).select('createdAt');

      const entryDates = new Set(
        recentEntries.map((entry) => localDateKey(entry.createdAt, tzOffset))
      );

      for (let i = 6; i >= 0; i -= 1) {
        const date = new Date(now.getTime() - i * DAY_MS);
        const dateKey = localDateKey(date, tzOffset);
        const shifted = new Date(date.getTime() + tzOffset * 60 * 1000);
        last7Days.push({
          day: dayNames[shifted.getUTCDay()],
          date: dateKey,
          hasEntry: entryDates.has(dateKey),
          isToday: dateKey === todayKey,
        });
      }

      todayEntries = await DecoyBlog.find({
        userId,
        createdAt: {
          $gte: startToday,
          $lt: new Date(startToday.getTime() + DAY_MS),
        },
      })
        .populate(
          'userId',
          'username displayName avatarUrl bio profileColor emojiStatus'
        )
        .sort({ createdAt: -1 });
    } else {
      for (let i = 6; i >= 0; i -= 1) {
        const date = new Date(now.getTime() - i * DAY_MS);
        const dateKey = localDateKey(date, tzOffset);
        const shifted = new Date(date.getTime() + tzOffset * 60 * 1000);
        last7Days.push({
          day: dayNames[shifted.getUTCDay()],
          date: dateKey,
          hasEntry: false,
          isToday: dateKey === todayKey,
        });
      }
    }

    // "Writers active" is real: distinct public authors in the last 7 days.
    const activeWriterIds = await DecoyBlog.distinct('userId', {
      isPublic: true,
      isDraft: false,
      createdAt: { $gte: new Date(now.getTime() - 7 * DAY_MS) },
    });

    res.status(200).json({
      success: true,
      today: {
        dateHeader: shiftedNow
          .toLocaleDateString('en-US', {
            weekday: 'long',
            month: 'short',
            day: 'numeric',
            timeZone: 'UTC',
          })
          .toUpperCase(),
        dailyPrompt: {
          text: promptText,
          activeWritersCount: activeWriterIds.length,
        },
        writingHabitNudge: {
          title: 'Build a daily writing habit',
          subtitle: 'Gentle nudge every evening',
          enabled: true,
        },
        streak: {
          streakDays: userStreak,
          label:
            userStreak > 0
              ? 'Keep the momentum going!'
              : 'Write today to start a streak',
          days: last7Days,
        },
        entries: decorateBlogs(todayEntries, userId),
      },
    });
  } catch (error) {
    console.error('[BlogController.getTodayData] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Explore Feed (Screenshots 2 & 6)
 * GET /api/blogs/explore
 */
exports.getExploreFeed = async (req, res) => {
  try {
    const {
      mood,
      tab = 'for_you',
      sort = 'newest',
      q,
      page = 1,
      limit = 10,
    } = req.query;

    const viewerId = req.user?.userId;
    const filter = { isPublic: true, isDraft: false };

    if (mood && mood !== 'All') {
      filter.mood = mood;
    }

    // Following tab filter.
    if (tab === 'following') {
      if (!viewerId) {
        return res.status(200).json({
          success: true,
          count: 0,
          total: 0,
          page: 1,
          pages: 1,
          hasMore: false,
          data: [],
          message: 'Sign in to see stories from writers you follow',
        });
      }

      const currentUser = await User.findById(viewerId).select('following');
      if (
        !currentUser ||
        !currentUser.following ||
        currentUser.following.length === 0
      ) {
        return res.status(200).json({
          success: true,
          count: 0,
          total: 0,
          page: 1,
          pages: 1,
          hasMore: false,
          data: [],
          message: 'No stories from followed users yet',
        });
      }
      filter.userId = { $in: currentUser.following };
    }

    // Free-text search across title, body and author.
    const cleanQuery = typeof q === 'string' ? q.trim() : '';
    if (cleanQuery) {
      const rx = new RegExp(escapeRegex(cleanQuery), 'i');
      const matchingAuthors = await User.find({
        $or: [{ username: rx }, { displayName: rx }],
      })
        .select('_id')
        .limit(50);

      filter.$or = [
        { title: rx },
        { content: rx },
        { mood: rx },
        ...(matchingAuthors.length
          ? [{ userId: { $in: matchingAuthors.map((user) => user._id) } }]
          : []),
      ];
    }

    let sortQuery = { likesCount: -1, createdAt: -1 };
    if (sort === 'newest') sortQuery = { createdAt: -1 };
    if (sort === 'oldest') sortQuery = { createdAt: 1 };

    const safeLimit = Math.max(1, Math.min(30, Number(limit) || 10));
    const safePage = Math.max(1, Number(page) || 1);

    const blogs = await DecoyBlog.find(filter)
      .populate(
        'userId',
        'username displayName avatarUrl bio profileColor emojiStatus'
      )
      .sort(sortQuery)
      .skip((safePage - 1) * safeLimit)
      .limit(safeLimit);

    const total = await DecoyBlog.countDocuments(filter);
    const pages = Math.ceil(total / safeLimit) || 1;

    res.status(200).json({
      success: true,
      count: blogs.length,
      total,
      page: safePage,
      pages,
      hasMore: safePage < pages,
      sort,
      data: decorateBlogs(blogs, viewerId),
    });
  } catch (error) {
    console.error('[BlogController.getExploreFeed] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Calendar Review & Entries (Screenshots 3 & 8)
 * GET /api/blogs/calendar/review
 */
exports.getCalendarData = async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const tzOffset = getTzOffset(req);
    const { month, year, selectedDate } = req.query;
    const shiftedNow = new Date(Date.now() + tzOffset * 60 * 1000);

    let queryYear = year
      ? parseInt(year, 10)
      : shiftedNow.getUTCFullYear();
    let queryMonth = month
      ? parseInt(month, 10) - 1
      : shiftedNow.getUTCMonth();

    if (!Number.isFinite(queryYear)) queryYear = shiftedNow.getUTCFullYear();
    if (!Number.isFinite(queryMonth)) queryMonth = shiftedNow.getUTCMonth();
    queryYear = Math.max(1970, Math.min(2100, queryYear));
    queryMonth = Math.max(0, Math.min(11, queryMonth));

    // Local month -> UTC query bounds.
    const startOfMonth = new Date(
      Date.UTC(queryYear, queryMonth, 1) - tzOffset * 60 * 1000
    );
    const endOfMonth = new Date(
      Date.UTC(queryYear, queryMonth + 1, 1) - tzOffset * 60 * 1000 - 1
    );

    const monthEntries = await DecoyBlog.find({
      userId,
      createdAt: { $gte: startOfMonth, $lte: endOfMonth },
    })
      .populate(
        'userId',
        'username displayName avatarUrl bio profileColor emojiStatus'
      )
      .sort({ createdAt: -1 });

    const activeDatesSet = new Set(
      monthEntries.map((entry) => localDateKey(entry.createdAt, tzOffset))
    );

    const user = await User.findById(userId);

    const todayKey = localDateKey(new Date(), tzOffset);
    const selectedKey =
      typeof selectedDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(selectedDate)
        ? selectedDate
        : todayKey;

    const selectedDayEntries = monthEntries.filter(
      (entry) => localDateKey(entry.createdAt, tzOffset) === selectedKey
    );

    res.status(200).json({
      success: true,
      calendar: {
        month: queryMonth + 1,
        year: queryYear,
        monthName: new Date(queryYear, queryMonth, 1).toLocaleString('en-US', {
          month: 'long',
          year: 'numeric',
        }),
        monthReview: {
          dayStreak: effectiveStreak(user, tzOffset),
          daysActive: activeDatesSet.size,
          entriesCount: monthEntries.length,
        },
        activeDates: Array.from(activeDatesSet),
        selectedDate: selectedKey,
        selectedDateEntries: decorateBlogs(selectedDayEntries, userId),
      },
    });
  } catch (error) {
    console.error('[BlogController.getCalendarData] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Create Blog Entry or Draft (Screenshots 3 & 7)
 * POST /api/blogs
 */
exports.createEntry = async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const {
      title,
      content,
      mood = 'Reflective',
      isPublic = false,
      isDraft = false,
      dailyPromptText,
      isPromptResponse = false,
      tags = [],
      tzOffset,
    } = req.body;

    if (!title || !content) {
      return res.status(400).json({ error: 'Title and content are required' });
    }

    if (content.length > 30000) {
      return res
        .status(400)
        .json({ error: 'Content exceeds 30,000 character limit' });
    }

    const newBlog = await DecoyBlog.create({
      userId,
      title,
      content,
      mood,
      isPublic: Boolean(isPublic),
      isDraft: Boolean(isDraft),
      dailyPrompt: {
        promptText: dailyPromptText || null,
        isPromptResponse: Boolean(isPromptResponse),
      },
      tags,
    });

    if (!isDraft) {
      await bumpStreak(userId, clampTzOffset(tzOffset));
    }

    // Followers get an Activity notification the moment a public story goes live.
    if (!isDraft && Boolean(isPublic)) {
      await notifyFollowersOfNewPost(userId, newBlog._id, req);
    }

    const populated = await DecoyBlog.findById(newBlog._id).populate(
      'userId',
      'username displayName avatarUrl bio profileColor emojiStatus'
    );

    res.status(201).json({
      success: true,
      message: isDraft ? 'Draft saved successfully' : 'Entry published successfully',
      entry: decorateBlogs([populated], userId)[0],
    });
  } catch (error) {
    console.error('[BlogController.createEntry] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get Single Blog Entry
 * GET /api/blogs/:id
 */
exports.getEntryById = async (req, res) => {
  try {
    const viewerId = req.user?.userId;
    const blog = await DecoyBlog.findById(req.params.id).populate(
      'userId',
      'username displayName avatarUrl bio profileColor emojiStatus'
    );

    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }

    if (!canViewBlog(blog, viewerId)) {
      return res.status(403).json({ error: 'This entry is private' });
    }

    const decorated = decorateBlogs([blog], viewerId)[0];

    let isFollowingAuthor = false;
    if (viewerId && decorated.authorId && decorated.authorId !== viewerId.toString()) {
      const viewer = await User.findById(viewerId).select('following');
      isFollowingAuthor = Boolean(
        viewer?.following?.some(
          (id) => id.toString() === decorated.authorId
        )
      );
    }

    res.status(200).json({
      success: true,
      blog: decorated,
      isFollowingAuthor,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Update Blog Entry or Draft
 * PUT /api/blogs/:id
 */
exports.updateEntry = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const blog = await DecoyBlog.findById(req.params.id);

    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }

    if (blog.userId.toString() !== userId.toString()) {
      return res.status(403).json({ error: 'Not authorized to edit this entry' });
    }

    const {
      title,
      content,
      mood,
      isPublic,
      isDraft,
      tags,
      dailyPromptText,
      isPromptResponse,
      tzOffset,
    } = req.body;

    const wasDraft = blog.isDraft;
    const wasPublic = blog.isPublic;

    if (title !== undefined) blog.title = title;
    if (content !== undefined) blog.content = content;
    if (mood !== undefined) blog.mood = mood;
    if (typeof isPublic === 'boolean') blog.isPublic = isPublic;
    if (typeof isDraft === 'boolean') blog.isDraft = isDraft;
    if (Array.isArray(tags)) blog.tags = tags;
    if (dailyPromptText !== undefined) {
      blog.dailyPrompt = {
        promptText: dailyPromptText || null,
        isPromptResponse: Boolean(isPromptResponse),
      };
    }

    await blog.save();

    // Publishing a draft counts as activity for the day.
    if (wasDraft && !blog.isDraft) {
      await bumpStreak(userId, clampTzOffset(tzOffset));
    }

    // Notify followers the first time a story becomes publicly visible
    // (a draft published, or a private entry flipped to public).
    if (blog.isPublic && !blog.isDraft && (wasDraft || !wasPublic)) {
      await notifyFollowersOfNewPost(userId, blog._id, req);
    }

    const populated = await DecoyBlog.findById(blog._id).populate(
      'userId',
      'username displayName avatarUrl bio profileColor emojiStatus'
    );

    res.status(200).json({
      success: true,
      blog: decorateBlogs([populated], userId)[0],
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Delete Blog Entry
 * DELETE /api/blogs/:id
 */
exports.deleteEntry = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const blog = await DecoyBlog.findById(req.params.id);

    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }

    if (blog.userId.toString() !== userId.toString()) {
      return res.status(403).json({ error: 'Not authorized to delete this entry' });
    }

    await Promise.all([
      BlogComment.deleteMany({ blogId: blog._id }),
      BlogNotification.deleteMany({ blogId: blog._id }),
      DecoyBlog.findByIdAndDelete(blog._id),
    ]);

    res.status(200).json({ success: true, message: 'Blog entry deleted' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Like on Public Story
 * POST /api/blogs/:id/like
 */
exports.toggleLike = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const blog = await DecoyBlog.findById(req.params.id);

    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }

    if (!blog.isPublic && blog.userId.toString() !== userId.toString()) {
      return res.status(403).json({ error: 'This entry is private' });
    }

    const alreadyLiked = blog.likes.some(
      (id) => id.toString() === userId.toString()
    );
    let liked = false;

    if (alreadyLiked) {
      blog.likes = blog.likes.filter(
        (id) => id.toString() !== userId.toString()
      );
      await BlogNotification.deleteOne({
        userId: blog.userId,
        actorId: userId,
        type: 'like',
        blogId: blog._id,
      });
    } else {
      blog.likes.push(userId);
      liked = true;
      await upsertNotification({
        userId: blog.userId,
        actorId: userId,
        type: 'like',
        blogId: blog._id,
      });
    }

    blog.likesCount = Math.max(
      blog.likes.length,
      (Number(blog.likesCount) || 0) + (liked ? 1 : -1),
      0
    );
    await blog.save();

    res.status(200).json({ success: true, liked, likesCount: blog.likesCount });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Bookmark on Public Story
 * POST /api/blogs/:id/bookmark
 */
exports.toggleBookmark = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const blog = await DecoyBlog.findById(req.params.id);

    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }

    if (!blog.isPublic && blog.userId.toString() !== userId.toString()) {
      return res.status(403).json({ error: 'This entry is private' });
    }

    const alreadyBookmarked = blog.bookmarks.some(
      (id) => id.toString() === userId.toString()
    );
    let bookmarked = false;

    if (alreadyBookmarked) {
      blog.bookmarks = blog.bookmarks.filter(
        (id) => id.toString() !== userId.toString()
      );
    } else {
      blog.bookmarks.push(userId);
      bookmarked = true;
    }

    await blog.save();

    res.status(200).json({
      success: true,
      bookmarked,
      bookmarksCount: blog.bookmarks.length,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Comments
 * GET    /api/blogs/:id/comments
 * POST   /api/blogs/:id/comments
 * DELETE /api/blogs/:id/comments/:commentId
 */
exports.getComments = async (req, res) => {
  try {
    const viewerId = req.user?.userId;
    const blog = await DecoyBlog.findById(req.params.id);
    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }
    if (!canViewBlog(blog, viewerId)) {
      return res.status(403).json({ error: 'This entry is private' });
    }

    const comments = await BlogComment.find({ blogId: blog._id })
      .populate(
        'userId',
        'username displayName avatarUrl profileColor emojiStatus'
      )
      .sort({ createdAt: 1 });

    const data = comments.map((comment) => {
      const obj = comment.toObject({ virtuals: true });
      const author = obj.userId;
      obj.authorId = author?._id?.toString() || author?.toString() || '';
      obj.isOwn = viewerId
        ? obj.authorId === viewerId.toString()
        : false;
      return obj;
    });

    // Keep the stored counter in sync with the actual collection.
    if (blog.commentsCount !== data.length) {
      blog.commentsCount = data.length;
      await blog.save();
    }

    res.status(200).json({
      success: true,
      count: data.length,
      data,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.addComment = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const content = (req.body?.content || '').trim();

    if (!content) {
      return res.status(400).json({ error: 'Comment cannot be empty' });
    }
    if (content.length > 2000) {
      return res
        .status(400)
        .json({ error: 'Comment cannot exceed 2,000 characters' });
    }

    const blog = await DecoyBlog.findById(req.params.id);
    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }
    if (!canViewBlog(blog, userId)) {
      return res.status(403).json({ error: 'This entry is private' });
    }

    const comment = await BlogComment.create({
      blogId: blog._id,
      userId,
      content,
    });

    blog.commentsCount = await BlogComment.countDocuments({
      blogId: blog._id,
    });
    await blog.save();

    await upsertNotification({
      userId: blog.userId,
      actorId: userId,
      type: 'comment',
      blogId: blog._id,
      commentId: comment._id,
      commentText: content,
    });

    const populated = await BlogComment.findById(comment._id).populate(
      'userId',
      'username displayName avatarUrl profileColor emojiStatus'
    );
    const obj = populated.toObject({ virtuals: true });
    const author = obj.userId;
    obj.authorId = author?._id?.toString() || author?.toString() || '';
    obj.isOwn = true;

    res.status(201).json({
      success: true,
      comment: obj,
      commentsCount: blog.commentsCount,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.deleteComment = async (req, res) => {
  try {
    const userId = req.user?.userId;
    const comment = await BlogComment.findById(req.params.commentId);

    if (!comment) {
      return res.status(404).json({ error: 'Comment not found' });
    }

    const blog = await DecoyBlog.findById(comment.blogId);
    if (!blog) {
      return res.status(404).json({ error: 'Blog entry not found' });
    }

    const isCommentOwner = comment.userId.toString() === userId.toString();
    const isBlogOwner = blog.userId.toString() === userId.toString();
    if (!isCommentOwner && !isBlogOwner) {
      return res
        .status(403)
        .json({ error: 'Not authorized to delete this comment' });
    }

    await Promise.all([
      BlogComment.findByIdAndDelete(comment._id),
      BlogNotification.deleteMany({ commentId: comment._id }),
    ]);

    blog.commentsCount = await BlogComment.countDocuments({
      blogId: blog._id,
    });
    await blog.save();

    res.status(200).json({
      success: true,
      message: 'Comment deleted',
      commentsCount: blog.commentsCount,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Follow on a writer
 * POST /api/blogs/authors/:id/follow
 */
exports.toggleFollow = async (req, res) => {
  try {
    const viewerId = req.user?.userId;
    const targetId = req.params.id;

    if (!targetId || targetId === viewerId.toString()) {
      return res.status(400).json({ error: 'You cannot follow yourself' });
    }

    const [viewer, target] = await Promise.all([
      User.findById(viewerId),
      User.findById(targetId),
    ]);

    if (!target) {
      return res.status(404).json({ error: 'Writer not found' });
    }
    if (!viewer) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const isFollowing = viewer.following.some(
      (id) => id.toString() === targetId.toString()
    );

    if (isFollowing) {
      viewer.following = viewer.following.filter(
        (id) => id.toString() !== targetId.toString()
      );
      target.followers = target.followers.filter(
        (id) => id.toString() !== viewerId.toString()
      );
      await BlogNotification.deleteOne({
        userId: target._id,
        actorId: viewer._id,
        type: 'follow',
      });
    } else {
      viewer.following.push(target._id);
      target.followers.push(viewer._id);
      await upsertNotification({
        userId: target._id,
        actorId: viewer._id,
        type: 'follow',
      });
    }

    await Promise.all([viewer.save(), target.save()]);

    res.status(200).json({
      success: true,
      following: !isFollowing,
      followersCount: target.followers.length,
      followingCount: target.following.length,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Notifications (bell)
 * GET   /api/blogs/notifications
 * PATCH /api/blogs/notifications/read
 */
exports.getNotifications = async (req, res) => {
  try {
    const userId = req.user?.userId;

    const notifications = await BlogNotification.find({ userId })
      .populate(
        'actorId',
        'username displayName avatarUrl profileColor emojiStatus'
      )
      .populate('blogId', 'title mood isPublic isDraft')
      .sort({ createdAt: -1 })
      .limit(60);

    const unreadCount = await BlogNotification.countDocuments({
      userId,
      isRead: false,
    });

    const data = notifications.map((notification) => {
      const obj = notification.toObject({ virtuals: true });
      obj.actor = obj.actorId;
      obj.blog = obj.blogId;
      delete obj.actorId;
      delete obj.blogId;
      return obj;
    });

    res.status(200).json({
      success: true,
      unreadCount,
      count: data.length,
      data,
    });
  } catch (error) {
    console.error('[BlogController.getNotifications] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

exports.markNotificationsRead = async (req, res) => {
  try {
    const userId = req.user?.userId;
    await BlogNotification.updateMany(
      { userId, isRead: false },
      { $set: { isRead: true } }
    );
    res.status(200).json({ success: true, unreadCount: 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get Profile Tab Data (Screenshots 4 & 9)
 * GET /api/blogs/profile
 */
exports.getUserProfile = async (req, res) => {
  try {
    const targetUserId = req.query.userId || req.user?.userId;
    if (!targetUserId) {
      return res.status(400).json({ error: 'Target user ID is required' });
    }

    const viewerId = req.user?.userId;
    const user = await User.findById(targetUserId);
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isOwner = Boolean(
      viewerId && viewerId.toString() === targetUserId.toString()
    );

    // The owner sees their private ("only me") entries here too; visitors only
    // see public stories.
    const postFilter = { userId: targetUserId, isDraft: false };
    if (!isOwner) postFilter.isPublic = true;

    const posts = await DecoyBlog.find(postFilter)
      .populate(
        'userId',
        'username displayName avatarUrl bio profileColor emojiStatus'
      )
      .sort({ createdAt: -1 });

    let drafts = [];
    if (isOwner) {
      drafts = await DecoyBlog.find({
        userId: targetUserId,
        isDraft: true,
      })
        .populate(
          'userId',
          'username displayName avatarUrl bio profileColor emojiStatus'
        )
        .sort({ updatedAt: -1 });
    }

    let saved = [];
    if (isOwner) {
      saved = await DecoyBlog.find({
        bookmarks: targetUserId,
      })
        .populate(
          'userId',
          'username displayName avatarUrl bio profileColor emojiStatus'
        )
        .sort({ createdAt: -1 });
    }

    let isFollowing = false;
    if (viewerId && !isOwner) {
      const viewer = await User.findById(viewerId).select('following');
      isFollowing = Boolean(
        viewer?.following?.some(
          (id) => id.toString() === targetUserId.toString()
        )
      );
    }

    const decoratedPosts = decorateBlogs(posts, viewerId);
    const decoratedSaved = decorateBlogs(saved, viewerId);
    const decoratedDrafts = decorateBlogs(drafts, viewerId);

    // Privacy: hide the photo / bio from people the owner restricted. The
    // owner always sees their own profile in full.
    const contactIds =
      viewerId && !isOwner
        ? await privacyService.contactIdsFor(viewerId, [targetUserId])
        : new Set();
    const privacyOpts = {
      isContact: contactIds.has(targetUserId.toString()),
      isSelf: isOwner,
    };
    const showPhoto = privacyService.canView(
      user.privacy,
      'profilePhoto',
      viewerId,
      privacyOpts
    );
    const showBio = privacyService.canView(
      user.privacy,
      'bio',
      viewerId,
      privacyOpts
    );

    res.status(200).json({
      success: true,
      profile: {
        id: user._id,
        username: user.username,
        displayName: user.displayName || user.username,
        bio: showBio ? user.bio : '',
        avatarUrl: showPhoto ? user.avatarUrl : '',
        profileColor: showPhoto ? user.profileColor : '',
        emojiStatus: showPhoto ? user.emojiStatus : '',
        photoHidden: !showPhoto,
        bioHidden: !showBio,
        phoneNumber: privacyService.canView(
          user.privacy,
          'phoneNumber',
          viewerId,
          privacyOpts
        )
          ? user.phoneNumber || ''
          : '',
        phoneHidden: !privacyService.canView(
          user.privacy,
          'phoneNumber',
          viewerId,
          privacyOpts
        ),
        birthday: privacyService.canView(
          user.privacy,
          'birthday',
          viewerId,
          privacyOpts
        )
          ? user.birthday || ''
          : '',
        birthdayHidden: !privacyService.canView(
          user.privacy,
          'birthday',
          viewerId,
          privacyOpts
        ),
        savedMusic: privacyService.canView(
          user.privacy,
          'savedMusic',
          viewerId,
          privacyOpts
        )
          ? user.savedMusic || []
          : [],
        savedMusicHidden: !privacyService.canView(
          user.privacy,
          'savedMusic',
          viewerId,
          privacyOpts
        ),
        gifts: privacyService.canView(
          user.privacy,
          'gifts',
          viewerId,
          privacyOpts
        )
          ? user.gifts || []
          : [],
        giftsHidden: !privacyService.canView(
          user.privacy,
          'gifts',
          viewerId,
          privacyOpts
        ),
        initials: (user.displayName || user.username)
          .substring(0, 2)
          .toUpperCase(),
        followersCount: user.followers?.length || 0,
        followingCount: user.following?.length || 0,
        isOwner,
        isFollowing,
        shareUrl: `${resolvePublicBaseUrl(req)}/u/${encodeURIComponent(
          user.username
        )}`,
        joinedAt: user.createdAt,
        counts: {
          posts: decoratedPosts.length,
          saved: decoratedSaved.length,
          drafts: decoratedDrafts.length,
        },
        posts: decoratedPosts,
        saved: decoratedSaved,
        drafts: decoratedDrafts,
      },
    });
  } catch (error) {
    console.error('[BlogController.getUserProfile] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Followers / Following lists
 * GET /api/blogs/profile/connections?type=followers|following&userId=<optional>
 *
 * Powers the tappable Followers / Following cards on a profile. Returns a
 * privacy-guarded summary of each connection so hidden photos / bios stay
 * hidden here too.
 */
exports.getConnections = async (req, res) => {
  try {
    const type = String(req.query.type || 'followers').toLowerCase();
    if (type !== 'followers' && type !== 'following') {
      return res.status(400).json({ error: 'Invalid connection type' });
    }

    const viewerId = req.user?.userId;
    const targetUserId = req.query.userId || viewerId;
    if (!targetUserId) {
      return res.status(400).json({ error: 'Target user ID is required' });
    }

    const user = await User.findById(targetUserId).select('followers following');
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }

    const isOwner = Boolean(
      viewerId && viewerId.toString() === targetUserId.toString()
    );
    const ids = (type === 'followers' ? user.followers : user.following) || [];

    if (ids.length === 0) {
      return res.status(200).json({ success: true, type, isOwner, data: [] });
    }

    const [people, viewer] = await Promise.all([
      User.find({ _id: { $in: ids }, isBot: { $ne: true } }).select(
        'username displayName avatarUrl bio profileColor emojiStatus privacy'
      ),
      viewerId ? User.findById(viewerId).select('following') : null,
    ]);

    const byId = new Map(
      people.map((person) => [person._id.toString(), person])
    );
    const viewerFollowing = new Set(
      (viewer?.following || []).map((id) => id.toString())
    );

    // One bulk contact check so "My Contacts" photo/bio audiences are honoured
    // for the whole list instead of per row.
    const contactIds =
      viewerId && !isOwner
        ? await privacyService.contactIdsFor(viewerId, ids)
        : new Set();

    const data = [];
    for (const rawId of ids) {
      const id = rawId.toString();
      const person = byId.get(id);
      if (!person) continue; // connection to a deleted/bot account

      const isSelf = Boolean(viewerId && id === viewerId.toString());
      const privacyOpts = { isContact: contactIds.has(id), isSelf };
      const showPhoto = privacyService.canView(
        person.privacy,
        'profilePhoto',
        viewerId,
        privacyOpts
      );
      const showBio = privacyService.canView(
        person.privacy,
        'bio',
        viewerId,
        privacyOpts
      );

      data.push({
        id,
        username: person.username,
        displayName: person.displayName || person.username,
        avatarUrl: showPhoto ? person.avatarUrl || '' : '',
        profileColor: showPhoto ? person.profileColor || '' : '',
        emojiStatus: showPhoto ? person.emojiStatus || '' : '',
        bio: showBio ? person.bio || '' : '',
        photoHidden: !showPhoto,
        isFollowing: viewerFollowing.has(id),
        isSelf,
      });
    }

    return res.status(200).json({ success: true, type, isOwner, data });
  } catch (error) {
    console.error('[BlogController.getConnections] Error:', error);
    return res.status(500).json({ error: error.message });
  }
};

/**
 * Public profile page (GET /u/:username)
 *
 * Renders the shareable profile link as real HTML so copies of the link open
 * a working profile instead of a 404 or a third-party domain. Only public,
 * non-draft stories are shown.
 */
exports.buildPublicProfilePage = async (username, requestedBaseUrl) => {
  const normalizedUsername = String(username || '').trim().toLowerCase();
  if (!/^[a-z0-9_]{3,30}$/.test(normalizedUsername)) {
    return {
      status: 404,
      html: renderPublicProfileNotFound(normalizedUsername.slice(0, 30)),
    };
  }

  const user = await User.findOne({ username: normalizedUsername }).lean();
  if (!user || user.isActive === false) {
    return {
      status: 404,
      html: renderPublicProfileNotFound(normalizedUsername),
    };
  }

  const publicFilter = {
    userId: user._id,
    isDraft: false,
    isPublic: true,
  };
  const [posts, totalStories] = await Promise.all([
    DecoyBlog.find(publicFilter)
      .select('title content mood createdAt')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean(),
    DecoyBlog.countDocuments(publicFilter),
  ]);

  const baseUrl =
    String(requestedBaseUrl || '').replace(/\/+$/, '') ||
    resolvePublicBaseUrl();

  return {
    status: 200,
    html: renderPublicProfilePage({ user, posts, baseUrl, totalStories }),
  };
};

/**
 * Export the authenticated user's journal as a downloadable JSON document.
 * GET /api/blogs/export
 *
 * Contains all of the user's own entries (drafts and private entries included —
 * it is their data), newest-last so the file reads chronologically.
 */
exports.exportBlogs = async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const entries = await DecoyBlog.find({ userId })
      .sort({ createdAt: 1 })
      .lean();

    const payload = {
      format: 'safeblog-journal-export',
      version: 1,
      exportedAt: new Date().toISOString(),
      count: entries.length,
      entries: entries.map((e) => ({
        id: e._id ? String(e._id) : undefined,
        title: e.title || '',
        content: e.content || '',
        mood: e.mood || 'Reflective',
        isPublic: Boolean(e.isPublic),
        isDraft: Boolean(e.isDraft),
        tags: Array.isArray(e.tags) ? e.tags : [],
        dailyPrompt: e.dailyPrompt?.promptText
          ? {
              promptText: e.dailyPrompt.promptText,
              isPromptResponse: Boolean(e.dailyPrompt.isPromptResponse),
            }
          : null,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
      })),
    };

    const date = new Date().toISOString().slice(0, 10);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set(
      'Content-Disposition',
      `attachment; filename="safeblog-journal-export-${date}.json"`
    );
    res.set('Cache-Control', 'no-store');
    res.status(200).send(JSON.stringify(payload, null, 2));
  } catch (error) {
    console.error('[BlogController.exportBlogs] Error:', error);
    res.status(500).json({ error: error.message });
  }
};
