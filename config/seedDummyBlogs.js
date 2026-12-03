require('dotenv').config();
const connectToDatabase = require('./db');
const { User, DecoyBlog } = require('../models');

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

// Dummy blogs across every mood: life-meaningful, funny, business & motivation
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
  {
    author: 'zoya_funny',
    title: 'I told my mom I work in IT. Now I am the family printer technician',
    content:
      'One innocent "I fix computers for a living" and suddenly every aunty in a 5 km radius has my number. Last Sunday I spent three hours discovering a printer is out of paper. It was out of paper. I have a degree. Please send help, and yes I do this for free because refusing would start a family war.',
    mood: 'Funny',
    tags: ['funny', 'family', 'tech'],
    likesCount: 96,
    commentsCount: 12,
  },
  {
    author: 'zoya_funny',
    title: 'The gym membership I bought to become "that person"',
    content:
      'You know the one — 5 AM, green smoothie, aesthetic leggings. I signed up in January full of dreams. My actual track record: one visit, twenty minutes on the treadmill, and a profound new friendship with the samosa stall outside. The gym is doing great. I am paying it monthly rent. We have an arrangement.',
    mood: 'Funny',
    tags: ['funny', 'fitness', 'life'],
    likesCount: 74,
    commentsCount: 9,
  },
  {
    author: 'zoya_funny',
    title: 'Autocorrect almost ended my relationship last Tuesday',
    content:
      'I meant to type "let\'s talk tonight". My phone, in its infinite wisdom, typed "let\'s walk tonight". Which sounds poetic until you realize we live 40 km apart and neither of us walks. Fifteen confused messages and one near-breakup later, autocorrect is officially banned from my keyboard. Phones are supposed to help us, not audition for drama writing.',
    mood: 'Funny',
    tags: ['funny', 'relationships', 'tech'],
    likesCount: 142,
    commentsCount: 23,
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
  {
    author: 'arjun_builds',
    title: 'Your first 100 customers are not your target market',
    content:
      'When we launched, I obsessed over the 100 "right" customers. The truth: my first 100 were friends, cousins, a former colleague and one very confused relative who bought twelve units. They did not validate my product. They validated that I could ship. Use the first 100 to learn how to sell, not who to serve. The real customer shows up around sale 101, and they will not look anything like your spreadsheet.',
    mood: 'Motivated',
    tags: ['business', 'startup', 'customers'],
    likesCount: 187,
    commentsCount: 26,
  },
  {
    author: 'arjun_builds',
    title: 'Side hustle math: why 20 focused hours beat 60 scattered ones',
    content:
      'For a year I worked "hard" — 60 hours a week across the job, the side project and about forty half-built ideas. Revenue: flat. Then I cut everything except one project and capped work at 20 focused hours weekly. Deep work blocks, no phone, one clear outcome per session. Revenue doubled in a quarter. Scattered hours create the feeling of progress. Focused hours create results.',
    mood: 'Motivated',
    tags: ['business', 'productivity', 'sidehustle'],
    likesCount: 165,
    commentsCount: 19,
  },
  {
    author: 'arjun_builds',
    title: 'I said no to my biggest client and my revenue doubled',
    content:
      'They were 40% of revenue and 80% of my stress. Every "quick call" became a weekend rewrite; every scope was a suggestion. I replaced them with three smaller clients at better rates and clear boundaries. Six months later revenue was up, sleep was up, and my work was better. The biggest client is not always the most valuable one. Sometimes the bravest business decision is subtraction.',
    mood: 'Motivated',
    tags: ['business', 'clients', 'boundaries'],
    likesCount: 233,
    commentsCount: 34,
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
  {
    author: 'meera_says',
    title: 'What my grandfather\'s silence taught me about love',
    content:
      'He never said "I love you". He said "eat first". He fixed my bicycle without being asked, sat with me during exam weeks without a word, and left newspapers on my table in the morning. I used to think love was loud. Now I know it is mostly quiet: someone showing up, repeatedly, expecting nothing back. I am learning to say it out loud — but I thank him in the language he left me.',
    mood: 'Reflective',
    tags: ['life', 'meaning', 'family'],
    likesCount: 289,
    commentsCount: 37,
  },
  {
    author: 'meera_says',
    title: 'You do not find yourself. You build yourself — one boring Tuesday at a time',
    content:
      'We love the montage: the retreat, the epiphany, the dramatic rebirth. Real change is quieter. It is the Tuesday you did not quit, the email you sent, the apology you made, the bed you made up. Nobody claps for these. They are the bricks. One day you look back and realize the version of you that felt impossible was built entirely out of unremarkable days you almost skipped.',
    mood: 'Reflective',
    tags: ['life', 'meaning', 'growth'],
    likesCount: 401,
    commentsCount: 52,
  },
  {
    author: 'meera_says',
    title: 'The quiet art of doing one thing at a time',
    content:
      'I used to braid three tasks and call it productivity. Writing while listening to a podcast while "resting". Half-present conversations. The result was not speed, just a permanent low-grade static. This month I tried one thing at a time — no tabs, no second screen. Tea took six minutes instead of sixty seconds. Everything got slower. Everything also got better.',
    mood: 'Calm',
    tags: ['life', 'calm', 'mindfulness'],
    likesCount: 176,
    commentsCount: 20,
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
  {
    author: 'kevin_writes',
    title: 'I failed my first pitch eleven times. The twelfth changed everything',
    content:
      'Eleven nos. Eleven versions of "not right now". Each one carved something sharper — my story, my numbers, my answers to the same three questions. The twelfth investor said yes in twenty minutes. Not because my deck was finally pretty, but because the first eleven meetings were the real education. Failure is not the opposite of success here. It is the tuition.',
    mood: 'Motivated',
    tags: ['motivation', 'startup', 'persistence'],
    likesCount: 198,
    commentsCount: 24,
  },
  {
    author: 'kevin_writes',
    title: 'Shipped v1 after 3 weeks of late nights',
    content:
      'Deleted half the features I originally planned and focused only on making the core loop feel snappy. Best decision I made this month. The app is not everything I imagined. It is enough to learn from, and real users found real bugs within hours. Building in public is terrifying and clarifying in equal measure.',
    mood: 'Happy',
    tags: ['buildinpublic', 'startup', 'win'],
    likesCount: 143,
    commentsCount: 18,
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
  {
    author: 'zoya_funny',
    title: 'I danced in the rain like nobody was filming',
    content:
      'And nobody was. For once in my life, the moment was not for the internet. No caption, no "vibes" playlist, no strategic angle. Just wet socks, a horrible rendition of my favorite song, and my street laughing with me. Highly recommend. Being unseen for five minutes is the new luxury.',
    mood: 'Happy',
    tags: ['happy', 'joy', 'life'],
    likesCount: 221,
    commentsCount: 27,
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
  {
    author: 'meera_says',
    title: 'It is okay to outgrow the version of you everyone liked',
    content:
      'The old me was agreeable, small, and easy to place. Changing meant watching some people quietly exit — they preferred the smaller version. For a while I thought I owed them that person. I did not. Growth is not betrayal. If the old room only fits the old you, then leaving is not abandonment. It is architecture.',
    mood: 'Sad',
    tags: ['healing', 'growth', 'life'],
    likesCount: 278,
    commentsCount: 36,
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
  {
    author: 'zoya_funny',
    title: 'I stopped doom-scrolling for 30 days — my anxiety got quiet',
    content:
      'My anxiety did not vanish. It got quieter. Thirty days without infinite scroll and I noticed things I had outsourced to my phone: which bird sings outside, how my friend laughs, how much of the "news" was just engineered outrage with a headline. The world still spins. I just stopped paying strangers for my worst imaginings.',
    mood: 'Anxious',
    tags: ['anxiety', 'digitaldetox', 'healing'],
    likesCount: 164,
    commentsCount: 22,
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
  {
    author: 'kevin_writes',
    title: 'I deleted every app that shouted at me',
    content:
      'Stepping away from the noise for 48 hours used to feel scary, and then suddenly my thoughts had room to breathe again. So I made it permanent for the shouty ones — red badges, infinite feeds, "you might like". My phone now does four things: calls, messages, maps, music. Best upgrade of the year. Peace, apparently, was a settings menu all along.',
    mood: 'Calm',
    tags: ['calm', 'mindfulness', 'digitaldetox'],
    likesCount: 152,
    commentsCount: 16,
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
  {
    author: 'meera_says',
    title: 'Three small things that carried me through a hard month',
    content:
      'One: a neighbor who left lemons at my door. Two: the sound of rain on a Sunday with no plans. Three: my own stubborn habit of writing one honest paragraph a day, even when the day had nothing to offer. Gratitude is not pretending life is easy. It is noticing who and what is holding you up while it is not.',
    mood: 'Grateful',
    tags: ['gratitude', 'life', 'meaning'],
    likesCount: 214,
    commentsCount: 25,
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
  {
    author: 'kevin_writes',
    title: 'Death of the mind, or just quiet?',
    content:
      'Sometimes stepping away from notifications for 48 hours feels scary at first, and then suddenly your thoughts have room to breathe again. I used to mistake stillness for emptiness. It is the opposite. It is where the real thoughts — the ones with no audience and no urgency — finally get air.',
    mood: 'Reflective',
    tags: ['reflection', 'calm', 'life'],
    likesCount: 134,
    commentsCount: 15,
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

  let created = 0;
  let skipped = 0;

  for (let i = 0; i < DUMMY_BLOGS.length; i++) {
    const blog = DUMMY_BLOGS[i];

    // Idempotent: skip if a blog with the same title already exists
    const existing = await DecoyBlog.findOne({ title: blog.title });
    if (existing) {
      skipped += 1;
      continue;
    }

    // Spread the posts across the last 24 days so the feed looks organic
    const createdAt = new Date();
    createdAt.setDate(createdAt.getDate() - (i % 24));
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

  const total = await DecoyBlog.countDocuments({ isPublic: true, isDraft: false });
  console.log(
    `[SeedBlogs] Done. Created: ${created}, already existed: ${skipped}, total public blogs in app: ${total}`
  );
  process.exit(0);
}

seedDummyBlogs().catch((err) => {
  console.error('[SeedBlogs] Error:', err);
  process.exit(1);
});