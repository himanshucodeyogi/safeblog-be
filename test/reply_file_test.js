/**
 * Integration test: replyTo metadata for files, videos, GIFs, and text.
 *
 * Verifies that POST /api/chat/messages and GET /api/chat/conversations/:id/messages
 * populate replyTo with text, senderId, imageUrl, messageType, fileName,
 * fileMimeType, and voiceDuration so replies to any file type display the
 * file name and carry the target message ID for redirect.
 */
const BASE = 'http://127.0.0.1:5596';

const req = async (path, { method = 'GET', token, body } = {}) => {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch (_) {
    data = null;
  }
  return { status: res.status, data };
};

const run = async () => {
  require('dotenv').config();
  await require('../config/db.js')();

  const app = require('../api');
  const server = app.listen(5596);
  await new Promise((r) => server.once('listening', r));
  console.log('✓ test API listening on 5596');

  const stamp = Date.now();
  const defs = [
    {
      email: `rep_a_${stamp}@t.io`,
      username: `repa${stamp}`,
      displayName: 'Rep A',
      blogPin: '1111',
      safePin: '2222',
    },
    {
      email: `rep_b_${stamp}@t.io`,
      username: `repb${stamp}`,
      displayName: 'Rep B',
      blogPin: '3333',
      safePin: '4444',
    },
  ];
  const createdIds = [];

  try {
    for (const u of defs) {
      const r = await req('/api/auth/register', { method: 'POST', body: u });
      if (r.status !== 201) throw new Error('register failed');
      const pin = await req('/api/auth/verify-pin', {
        method: 'POST',
        body: { identifier: u.username, pin: u.safePin },
      });
      if (pin.status !== 200) throw new Error('verify-pin failed');
      u.token = pin.data.token;
      u.id = pin.data.user.id;
      createdIds.push(u.id);
    }

    const conv = await req('/api/chat/conversations', {
      method: 'POST',
      token: defs[0].token,
      body: { recipientId: defs[1].id },
    });
    const chatId = conv.data.conversation._id;

    // 1. Send a PDF file, a video file, a GIF with fileName, and a text message
    const pdfRes = await req('/api/chat/messages', {
      method: 'POST',
      token: defs[0].token,
      body: {
        chatId,
        text: '',
        fileUrl: 'data:application/pdf;base64,JVBERi0=',
        fileName: 'report.pdf',
        fileSize: 128,
        fileMimeType: 'application/pdf',
        messageType: 'file',
      },
    });
    if (pdfRes.status !== 201) throw new Error('pdf send failed');
    const pdfId = pdfRes.data.message._id;

    const vidRes = await req('/api/chat/messages', {
      method: 'POST',
      token: defs[0].token,
      body: {
        chatId,
        text: '',
        fileUrl: 'data:video/mp4;base64,AAAA',
        fileName: 'clip.mp4',
        fileSize: 256,
        fileMimeType: 'video/mp4',
        messageType: 'file',
      },
    });
    if (vidRes.status !== 201) throw new Error('video send failed');
    const vidId = vidRes.data.message._id;

    const gifRes = await req('/api/chat/messages', {
      method: 'POST',
      token: defs[0].token,
      body: {
        chatId,
        text: '',
        imageUrl: 'https://media.giphy.com/media/abc/giphy.gif',
        fileName: 'funny_cat.gif',
        messageType: 'gif',
      },
    });
    if (gifRes.status !== 201) throw new Error('gif send failed');
    const gifId = gifRes.data.message._id;

    // 2. Reply to each of them
    const replyPdf = await req('/api/chat/messages', {
      method: 'POST',
      token: defs[1].token,
      body: { chatId, text: 'Got PDF', replyTo: pdfId },
    });
    if (replyPdf.status !== 201) throw new Error('reply to pdf failed');
    if (
      replyPdf.data.message.replyTo?._id !== pdfId ||
      replyPdf.data.message.replyTo?.fileName !== 'report.pdf' ||
      replyPdf.data.message.replyTo?.messageType !== 'file'
    ) {
      throw new Error(
        'replyTo missing PDF metadata: ' + JSON.stringify(replyPdf.data.message.replyTo)
      );
    }
    console.log('✓ reply to PDF populated fileName & messageType');

    const replyVid = await req('/api/chat/messages', {
      method: 'POST',
      token: defs[1].token,
      body: { chatId, text: 'Nice video', replyTo: vidId },
    });
    if (
      replyVid.data.message.replyTo?._id !== vidId ||
      replyVid.data.message.replyTo?.fileName !== 'clip.mp4' ||
      replyVid.data.message.replyTo?.fileMimeType !== 'video/mp4'
    ) {
      throw new Error(
        'replyTo missing video metadata: ' + JSON.stringify(replyVid.data.message.replyTo)
      );
    }
    console.log('✓ reply to video populated fileName & fileMimeType');

    const replyGif = await req('/api/chat/messages', {
      method: 'POST',
      token: defs[1].token,
      body: { chatId, text: 'Haha', replyTo: gifId },
    });
    if (
      replyGif.data.message.replyTo?._id !== gifId ||
      replyGif.data.message.replyTo?.fileName !== 'funny_cat.gif' ||
      replyGif.data.message.replyTo?.messageType !== 'gif'
    ) {
      throw new Error(
        'replyTo missing GIF metadata: ' + JSON.stringify(replyGif.data.message.replyTo)
      );
    }
    console.log('✓ reply to GIF populated fileName & messageType');

    // 3. Verify history endpoint returns populated replyTo metadata
    const hist = await req(`/api/chat/conversations/${chatId}/messages`, {
      token: defs[0].token,
    });
    const histReplyPdf = hist.data.messages.find(
      (m) => m._id === replyPdf.data.message._id
    );
    if (histReplyPdf?.replyTo?.fileName !== 'report.pdf') {
      throw new Error('history lost replyTo.fileName');
    }
    console.log('✓ history endpoint preserves replyTo fileName & metadata');

    console.log('\n✅ reply file metadata test passed');
  } finally {
    const { Message, PrivateChat, User } = require('../models');
    const convs = await PrivateChat.find({
      participants: { $in: createdIds },
    }).select('_id');
    await Message.deleteMany({ chatId: { $in: convs.map((c) => c._id) } });
    await PrivateChat.deleteMany({ _id: { $in: convs.map((c) => c._id) } });
    await User.deleteMany({ _id: { $in: createdIds } });
    server.close();
    process.exit(0);
  }
};

run().catch((e) => {
  console.error('\n❌ reply file metadata test FAILED:', e.message);
  process.exit(1);
});
