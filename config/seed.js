require('dotenv').config();
const connectToDatabase = require('./db');
const { User } = require('../models');

async function seed() {
  console.log('[Seed] Connecting to MongoDB...');
  await connectToDatabase();

  console.log('[Seed] Checking for default user @kevin_writes...');
  let kevin = await User.findOne({ username: 'kevin_writes' });

  const blogPinHash = await User.hashPin('1234');
  const safePinHash = await User.hashPin('9999');

  if (!kevin) {
    kevin = await User.create({
      username: 'kevin_writes',
      displayName: 'Kevin',
      email: 'kevin_writes@safeblog.app',
      bio: 'Startup stories, discipline diaries and honest reflections.',
      blogPinHash,
      safePinHash,
      streakCount: 1,
    });
    console.log('[Seed] Created @kevin_writes with PINs: Blog=1234, Safe=9999');
  } else {
    kevin.blogPinHash = blogPinHash;
    kevin.safePinHash = safePinHash;
    await kevin.save();
    console.log('[Seed] Updated @kevin_writes with PINs: Blog=1234, Safe=9999');
  }

  console.log('[Seed] Seeding completed successfully!');
  process.exit(0);
}

seed().catch((err) => {
  console.error('[Seed] Error:', err);
  process.exit(1);
});
