/**
 * Removes ephemeral typing-test users (and their chats/messages) created by
 * typing_e2e.js. Safe to run any time — only touches emails matching
 * typer[ab|NN]_<digits>@safeblog.test.
 *
 * Run from repo root: node cleanup_typetest.js
 */
require('dotenv').config();
const mongoose = require('mongoose');
const { User, PrivateChat, Message } = require('./models');

(async () => {
  await mongoose.connect(process.env.MONGODB_URI);
  console.log('connected');

  const users = await User.find({ email: /^typer[a-z0-9_]*_\d+@safeblog\.test$/ }).select('_id email');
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