/**
 * Removes ephemeral test/dummy users created by verification scripts and
 * integration tests, along with everything they own (blogs, comments,
 * notifications, chats and messages).
 *
 * Matches addresses like alice_<ts>@safeblog.test, bob_<ts>@safeblog.test,
 * react_a, react_b, dbg_a and dbg_b users @safeblog.test, *_@x.test, *_@t.io, *_@test.local,
 * cfsmoke_*_<ts>@safeblog.test, plus the fixgoogle/finaltest/logintest
 * @example.com probes. Never touches real users or the seeded blog authors
 * (@safeblog.app).
 *
 * Run from repo root: node cleanup_testusers.js
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { User, DecoyBlog, BlogComment, BlogNotification, PrivateChat, Message } = require('./models');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('connected');

  const testEmailPatterns = [
    /@(safeblog\.test|x\.test|t\.io|test\.local|workerd\.test)$/i,
    /^(probe|steps|direct|viaapi|shimtest|typer|cfsmoke)[_a-z0-9]*_\d+@/i,
    /^(fixgoogle|fixgoogle2|finaltest|logintest)@example\.com$/i,
  ];

  const users = await User.find({ $or: testEmailPatterns.map((p) => ({ email: p })) })
    .select('_id email username')
    .lean();
  console.log('test users found:', users.length);
  if (users.length === 0) {
    await mongoose.disconnect();
    return;
  }

  const userIds = users.map((u) => u._id);

  const blogs = await DecoyBlog.find({ userId: { $in: userIds } }).select('_id').lean();
  const blogIds = blogs.map((b) => b._id);

  const deletedComments = await BlogComment.deleteMany({
    $or: [{ userId: { $in: userIds } }, { blogId: { $in: blogIds } }],
  });
  const deletedNotifications = await BlogNotification.deleteMany({
    $or: [
      { userId: { $in: userIds } },
      { actorId: { $in: userIds } },
      { blogId: { $in: blogIds } },
    ],
  });
  const deletedBlogs = await DecoyBlog.deleteMany({ _id: { $in: blogIds } });

  const chats = await PrivateChat.find({ participants: { $in: userIds } }).select('_id').lean();
  const chatIds = chats.map((c) => c._id);
  const deletedMessages = chatIds.length
    ? await Message.deleteMany({ chatId: { $in: chatIds } })
    : { deletedCount: 0 };
  const deletedChats = chatIds.length
    ? await PrivateChat.deleteMany({ _id: { $in: chatIds } })
    : { deletedCount: 0 };

  const deletedUsers = await User.deleteMany({ _id: { $in: userIds } });

  // Remove dangling references left behind in real users' profiles and blogs.
  await User.updateMany({}, { $pull: { followers: { $in: userIds }, following: { $in: userIds } } });
  await DecoyBlog.updateMany({}, { $pull: { likes: { $in: userIds }, bookmarks: { $in: userIds } } });

  console.log(
    `deleted: ${deletedUsers.deletedCount} users, ${deletedBlogs.deletedCount} blogs, ` +
      `${deletedComments.deletedCount} comments, ${deletedNotifications.deletedCount} notifications, ` +
      `${deletedChats.deletedCount} chats, ${deletedMessages.deletedCount} messages`
  );
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
