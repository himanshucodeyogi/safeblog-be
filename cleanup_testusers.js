/**
 * Removes ephemeral test users created by verification scripts
 * (typing_e2e.js, cf_smoke_test.js, the Workers dev probes).
 *
 * Matches addresses like probe_<ts>@workerd.test, steps_<ts>@x.test,
 * typera_<ts>@safeblog.test, cfsmoke_*_<ts>@safeblog.test, etc., plus any
 * leftover @workerd.test / @x.test account. Never touches real users.
 *
 * Run from repo root: node cleanup_testusers.js
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { User, PrivateChat, Message } = require('./models');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('connected');

  const patterns = [
    /^(probe|steps|direct|viaapi|shimtest|typer|cfsmoke)[_a-z0-9]*_\d+@/i,
    /@workerd\.test$/i,
    /@x\.test$/i,
  ];
  const users = await User.find({ $or: patterns.map((p) => ({ email: p })) }).select('_id');
  console.log('test users found:', users.length);
  if (users.length === 0) {
    await mongoose.disconnect();
    return;
  }

  const ids = users.map((u) => u._id);
  const chats = await PrivateChat.find({ participants: { $in: ids } }).select('_id');
  const chatIds = chats.map((c) => c._id);
  const deletedMessages = chatIds.length ? (await Message.deleteMany({ chatId: { $in: chatIds } })).deletedCount : 0;
  const deletedChats = chatIds.length ? (await PrivateChat.deleteMany({ _id: { $in: chatIds } })).deletedCount : 0;
  const deletedUsers = (await User.deleteMany({ _id: { $in: ids } })).deletedCount;

  console.log(`deleted: ${deletedUsers} users, ${deletedChats} chats, ${deletedMessages} messages`);
  await mongoose.disconnect();
})().catch((e) => {
  console.error(e);
  process.exit(1);
});