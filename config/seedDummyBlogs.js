require('dotenv').config();
const connectToDatabase = require('./db');
const { User, DecoyBlog, BlogComment, BlogNotification } = require('../models');

// Dummy authors so the Explore feed looks alive with real-ish voices
const AUTHORS = [
  {
    username: 'kevin_writes',
    displayName: 'Kevin',
    bio: 'Startup stories, discipline diaries and honest reflections.',
  },
  {
    username: 'meera_says',
    displayName: 'Meera Kapoor',
    bio: 'Writing about life, slow mornings & the meaning of small things.',
  },
  {
    username: 'arjun_builds',
    displayName: 'Arjun Mehta',
    bio: 'Founder. Business, money mistakes and lessons learned out loud.',
  },
  {
    username: 'zoya_funny',
    displayName: 'Zoya Khan',
    bio: 'Professional overthinker, part-time humor dealer.',
  },
];

// Exactly 10 dummy blogs across every mood: funny, business, life-meaningful,
// motivation, happy, healing, anxious, calm, grateful & reflective.
const DUMMY_BLOGS = [
  // — FUNNY 😂 —
  {
    author: 'zoya_funny',
    title: 'My attempt at meal prepping lasted exactly 45 minutes',
    content:
      'I bought twelve containers, watched nine recipe videos and felt like a nutrition influencer. Then I cooked. Forty-five minutes later the smoke alarm was composing its own memoir and my "healthy chicken bowls" had fused into one single pan-brick. I ordered pizza, ate it over the sink like a raccoon, and honestly? Best meal of the week. Meal prep era: postponed indefinitely.',
    mood: 'Funny',
    tags: ['funny', 'life', 'food'],
    likesCount: 128,
    commentsCount: 17,
  },

  // — BUSINESS & MONEY 💼🔥 —
  {
    author: 'arjun_builds',
    title: 'I raised my freelance rates by 40% and lost zero clients',
    content:
      'For two years I priced like I was apologizing for existing. Then one client burned out, I had to pick up the pieces, and I realized: nobody values the cheap option, they fear it. I rewrote my proposal, added 40%, explained the outcomes instead of the hours. Zero clients left. Two told me the price finally made them trust the work. Lesson: your rate is not a number, it is a signal about what people get.',
    mood: 'Motivated',
    tags: ['business', 'money', 'freelancing'],
    likesCount: 210,
    commentsCount: 31,
  },

  // — LIFE & MEANING 🌙 —
  {
    author: 'meera_says',
    title: 'The day I stopped explaining myself to people',
    content:
      'For most of my twenties I carried a portable lawyer everywhere — explaining my choices, my job, my silence, my no. Then one evening I simply said "this is what I am doing" and did not add a justification. The room did not collapse. People adjusted. Turns out the people who need paragraphs to understand you were never going to read them anyway. Peace was on the other side of the unspoken sentence.',
    mood: 'Reflective',
    tags: ['life', 'meaning', 'boundaries'],
    likesCount: 312,
    commentsCount: 41,
  },

  // — MOTIVATION —
  {
    author: 'kevin_writes',
    title: 'Discipline is just self-respect with a deadline',
    content:
      'I used to think discipline was punishment — a whip I had to keep cracking. Then I reframed it: every promise I keep to myself is a deposit of trust in my own account. Skipped workouts were withdrawals. Small completed tasks were deposits. Confidence is not a trait, it is a bank balance. Start today with one deposit: the smallest thing you promised yourself, done before noon.',
    mood: 'Motivated',
    tags: ['motivation', 'discipline', 'habits'],
    likesCount: 256,
    commentsCount: 28,
  },

  // — HAPPY 😄 —
  {
    author: 'meera_says',
    title: 'Today a stranger returned my wallet with a note inside',
    content:
      'Dropped my wallet somewhere between the metro and office. A man found it, rode two stations out of his way to return it, and left a note: "You look like you are having a long week. It will get better. — a stranger who was once helped too." No name, no money touched. I stood on the footpath and cried a little. Proof that the world is still quietly being kind when nobody is watching.',
    mood: 'Happy',
    tags: ['happy', 'kindness', 'life'],
    likesCount: 367,
    commentsCount: 45,
  },

  // — SAD / HEALING —
  {
    author: 'meera_says',
    title: 'Grieving a friendship nobody else knew about',
    content:
      'It ended without a fight — just silence, and then years. People told me to move on because "you were not even that close". They did not see the 2 AM voice notes, the way we celebrated each other, the shared language. You are allowed to grieve things that were never officially yours. Loss does not need an audience to be real.',
    mood: 'Sad',
    tags: ['healing', 'friendship', 'life'],
    likesCount: 245,
    commentsCount: 33,
  },

  // — ANXIOUS —
  {
    author: 'kevin_writes',
    title: 'What finally helped my 2 AM panic attacks',
    content:
      'For months, 2 AM was a trap: heart pounding, brain drafting worst-case scenarios like a thriller writer. What helped was not a hack. It was boring, repeatable things — no caffeine after 2 PM, a nightly brain dump on paper, feet on the floor, counting five senses. The panic still visits sometimes. Now I know it is a wave, and waves always retreat. You are not your 2 AM thoughts.',
    mood: 'Anxious',
    tags: ['anxiety', 'healing', 'mindset'],
    likesCount: 189,
    commentsCount: 30,
  },

  // — CALM 🌿 —
  {
    author: 'meera_says',
    title: 'Slow mornings: the luxury nobody posts about',
    content:
      'No alarm, no podcast, no productivity. Just a glass of water, sunlight doing its slow work across the floor, and coffee I drank without doing anything else. For years I thought rest needed to be earned or optimized. This week I learned it just needs to be allowed. The day ahead is loud. Let the morning be soft.',
    mood: 'Calm',
    tags: ['calm', 'slowliving', 'life'],
    likesCount: 205,
    commentsCount: 21,
  },

  // — GRATEFUL 🙏 —
  {
    author: 'zoya_funny',
    title: 'The chaiwala who remembers my order and my name',
    content:
      'Every evening, same stall, same "extra adrak wali?". He knows my name, my bad days (I tip extra when quiet), and my terrible attempts at hindi film dialogue. He could have forgotten me a thousand times over. Instead he remembers. There is a whole economics of kindness happening at a thela outside my office, and it runs on chai and consistency.',
    mood: 'Grateful',
    tags: ['gratitude', 'kindness', 'life'],
    likesCount: 193,
    commentsCount: 19,
  },

  // — REFLECTIVE ⭐ —
  {
    author: 'arjun_builds',
    title: 'The most expensive business advice was free',
    content:
      'A mentor, over chai, said: "You are not building a product, you are building a machine that learns." I had heard "build in public" and "iterate" as slogans. That sentence made them real. Every failure became data instead of shame. The most valuable things I have learned in business were never behind a paywall. They were behind the awkwardness of asking someone older and wiser.',
    mood: 'Reflective',
    tags: ['business', 'mentorship', 'reflection'],
    likesCount: 158,
    commentsCount: 18,
  },
];

async function seedDummyBlogs() {
  console.log('[SeedBlogs] Connecting to MongoDB...');
  await connectToDatabase();

  // Ensure authors exist
  const authorIds = {};
  for (const author of AUTHORS) {
    let user = await User.findOne({ username: author.username });
    if (!user) {
      const randomPin = String(Math.floor(1000 + Math.random() * 9000));
      user = await User.create({
        username: author.username,
        displayName: author.displayName,
        email: `${author.username}@safeblog.app`,
        bio: author.bio,
        blogPinHash: await User.hashPin(randomPin),
        safePinHash: await User.hashPin(randomPin),
        streakCount: Math.floor(Math.random() * 20) + 3,
      });
      console.log(`[SeedBlogs] Created author @${author.username}`);
    }
    authorIds[author.username] = user._id;
  }

  const dummyAuthorIds = Object.values(authorIds);
  const keepTitles = DUMMY_BLOGS.map((blog) => blog.title);

  // Remove any older seeded dummy blogs that are no longer in the curated 10.
  const staleBlogs = await DecoyBlog.find({
    userId: { $in: dummyAuthorIds },
    title: { $nin: keepTitles },
  }).select('_id');
  const staleBlogIds = staleBlogs.map((blog) => blog._id);

  if (staleBlogIds.length > 0) {
    await BlogComment.deleteMany({ blogId: { $in: staleBlogIds } });
    await BlogNotification.deleteMany({ blogId: { $in: staleBlogIds } });
    await DecoyBlog.deleteMany({ _id: { $in: staleBlogIds } });
  }

  let created = 0;
  let updated = 0;

  for (let i = 0; i < DUMMY_BLOGS.length; i++) {
    const blog = DUMMY_BLOGS[i];

    const existing = await DecoyBlog.findOne({
      userId: { $in: dummyAuthorIds },
      title: blog.title,
    });

    if (existing) {
      existing.userId = authorIds[blog.author];
      existing.content = blog.content;
      existing.mood = blog.mood;
      existing.tags = blog.tags;
      existing.isPublic = true;
      existing.isDraft = false;
      await existing.save();
      updated += 1;
      continue;
    }

    // Spread the posts across the last 10 days so the feed looks organic
    const createdAt = new Date();
    createdAt.setDate(createdAt.getDate() - i);
    createdAt.setHours(9 + (i % 10), (i * 7) % 60, 0, 0);

    await DecoyBlog.create({
      userId: authorIds[blog.author],
      title: blog.title,
      content: blog.content,
      mood: blog.mood,
      isPublic: true,
      isDraft: false,
      tags: blog.tags,
      likesCount: blog.likesCount || 0,
      commentsCount: blog.commentsCount || 0,
      createdAt,
    });
    created += 1;
  }

  const total = await DecoyBlog.countDocuments({
    userId: { $in: dummyAuthorIds },
    isPublic: true,
    isDraft: false,
  });
  console.log(
    `[SeedBlogs] Done. Created: ${created}, updated: ${updated}, removed stale: ${staleBlogIds.length}, dummy blogs now: ${total}`
  );
  process.exit(0);
}

seedDummyBlogs().catch((err) => {
  console.error('[SeedBlogs] Error:', err);
  process.exit(1);
});
