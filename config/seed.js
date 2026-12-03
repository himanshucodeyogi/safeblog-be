require('dotenv').config();
const connectToDatabase = require('./db');
const { User, DecoyBlog, PrivateChat, Message } = require('../models');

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

  // Create or update contact Rakesh Sehgal Sir
  let rakesh = await User.findOne({ username: 'rakesh_sehgal' });
  if (!rakesh) {
    rakesh = await User.create({
      username: 'rakesh_sehgal',
      displayName: 'Rakesh Sehgal Sir',
      email: 'rakesh@safeblog.app',
      blogPinHash: await User.hashPin('0000'),
      safePinHash: await User.hashPin('1111'),
    });
    console.log('[Seed] Created contact @rakesh_sehgal');
  }

  // Create conversation between Kevin and Rakesh if not existing
  let chat = await PrivateChat.findOne({
    participants: { $all: [kevin._id, rakesh._id] },
  });

  if (!chat) {
    chat = await PrivateChat.create({
      participants: [kevin._id, rakesh._id],
      lastMessagePreview: '7827405083',
      lastMessageAt: new Date(),
      lastMessageSender: rakesh._id,
    });

    // Add initial messages matching screenshot
    await Message.create([
      {
        chatId: chat._id,
        senderId: rakesh._id,
        text: 'beta koshish jari hai. har district se alag alag support rehta hai.',
        timestamp: new Date('2025-08-11T17:09:00'),
        reactions: [{ user: kevin._id, emoji: '❤️' }],
      },
      {
        chatId: chat._id,
        senderId: kevin._id,
        text: 'Sir g, aaj ki meeting ka uddeshya kya tha?',
        timestamp: new Date('2025-09-05T18:50:00'),
        isRead: true,
      },
      {
        chatId: chat._id,
        senderId: rakesh._id,
        text: 'Beta ye sir hamari kuch madad kar rahe hain chijon ko sudharne me',
        timestamp: new Date('2025-09-07T10:11:00'),
      },
      {
        chatId: chat._id,
        senderId: rakesh._id,
        text: 'Isliye students se baat karna chahte they',
        timestamp: new Date('2025-09-07T10:11:30'),
        reactions: [{ user: kevin._id, emoji: '❤️' }],
      },
      {
        chatId: chat._id,
        senderId: kevin._id,
        text: 'Good evening sir g, apna number share kar dijiye. Mere papa ji aapse baat karna chahte hain.',
        timestamp: new Date('2025-09-09T18:02:00'),
        isRead: true,
      },
      {
        chatId: chat._id,
        senderId: rakesh._id,
        text: 'good evening beta',
        timestamp: new Date('2025-09-10T12:20:00'),
      },
      {
        chatId: chat._id,
        senderId: rakesh._id,
        text: '7827405083',
        timestamp: new Date('2025-09-10T12:21:00'),
      },
    ]);
    console.log('[Seed] Created sample conversation and messages');
  }

  // Create sample decoy blogs
  const blogCount = await DecoyBlog.countDocuments({ userId: kevin._id });
  if (blogCount === 0) {
    await DecoyBlog.create([
      {
        userId: kevin._id,
        title: 'Shipped v1 after 3 weeks of late nights',
        content:
          'Deleted half the features I originally planned and focused only on making the core loop feel snappy. Best decision I made this month.',
        mood: 'Happy',
        isPublic: true,
        isDraft: false,
        likesCount: 23,
        commentsCount: 5,
        readTimeMinutes: 1,
      },
      {
        userId: kevin._id,
        title: 'Death of the mind, or just quiet?',
        content:
          'Sometimes stepping away from notifications for 48 hours feels scary at first, and then suddenly your thoughts have room to breathe again.',
        mood: 'Reflective',
        isPublic: true,
        isDraft: false,
        likesCount: 14,
        commentsCount: 4,
        readTimeMinutes: 2,
      },
    ]);
    console.log('[Seed] Created sample decoy blogs');
  }

  console.log('[Seed] Seeding completed successfully!');
  process.exit(0);
}

seed().catch((err) => {
  console.error('[Seed] Error:', err);
  process.exit(1);
});
