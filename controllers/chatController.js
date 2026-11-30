const mongoose = require('mongoose');
const { PrivateChat, Message, User } = require('../models');
const sseService = require('../services/sseService');
const fcmService = require('../services/fcmService');

/**
 * User Discovery in Secret Interface (PRD Section 2)
 * Searches for users by exact or prefix username / email
 * GET /api/chat/users/search
 */
exports.searchUsers = async (req, res) => {
  try {
    const { q } = req.query;
    const currentUserId = req.user.userId;

    if (!q || q.trim().length < 2) {
      return res.status(400).json({ error: 'Search query must be at least 2 characters' });
    }

    const cleanQuery = q.trim().toLowerCase();

    // Find users by username or email, excluding current user
    const users = await User.find({
      _id: { $ne: currentUserId },
      $or: [
        { username: cleanQuery },
        { email: cleanQuery },
        { username: { $regex: '^' + cleanQuery, $options: 'i' } },
      ],
    })
      .select('_id username displayName avatarUrl')
      .limit(20);

    res.status(200).json({ success: true, count: users.length, users });
  } catch (error) {
    console.error('[ChatController.searchUsers] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get Telegram-Style Conversations List (Screenshots 11 & 13)
 * GET /api/chat/conversations
 */
exports.getConversations = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { folder, archived } = req.query;

    const query = {
      participants: userId,
    };

    if (archived === 'true') {
      query.archivedBy = userId;
    } else {
      query.archivedBy = { $ne: userId };
    }

    if (folder && folder !== 'all') {
      query.folder = folder;
    }

    const chats = await PrivateChat.find(query)
      .populate('participants', 'username displayName avatarUrl lastActiveDate')
      // Fetch only preview-relevant fields for lastMessage. fileUrl/imageUrl
      // can hold multi-MB base64 payloads that the chat list never renders —
      // sending them made the list response huge (slow to load on mobile).
      .populate(
        'lastMessage',
        'text senderId isRead messageType fileName fileSize timestamp'
      )
      .sort({ lastMessageAt: -1 })
      .lean();

    const totalArchived = await PrivateChat.countDocuments({
      participants: userId,
      archivedBy: userId,
    });

    // Sort: Pinned chats first, then by last message timestamp
    chats.sort((a, b) => {
      const aPinned = a.pinnedBy && a.pinnedBy.some((p) => p.toString() === userId.toString());
      const bPinned = b.pinnedBy && b.pinnedBy.some((p) => p.toString() === userId.toString());
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;
      return new Date(b.lastMessageAt) - new Date(a.lastMessageAt);
    });

    // Format chat list for Telegram-style UI
    const formattedChats = chats.map((chat) => {
      const otherParticipant = chat.participants.find(
        (p) => p._id.toString() !== userId.toString()
      ) || chat.participants[0];

      // unreadCounts is a Map field. With .lean() it arrives as a plain
      // object instead of a Map — support both shapes.
      const unreadCount = chat.unreadCounts
        ? (chat.unreadCounts.get
            ? chat.unreadCounts.get(userId.toString()) || 0
            : chat.unreadCounts[userId.toString()] || 0)
        : 0;

      const isMuted =
        chat.mutedBy &&
        chat.mutedBy.some((m) => m.toString() === userId.toString());
      const isPinned = chat.pinnedBy && chat.pinnedBy.some((p) => p.toString() === userId.toString());
      const isArchived = chat.archivedBy && chat.archivedBy.some((p) => p.toString() === userId.toString());

      // Live typing flag (only while TTL unexpired and set by the OTHER user)
      // so the chat list can show "typing..." cross-instance, without SSE.
      const otherTypingUntil =
        chat.typingBy &&
        chat.typingUntil &&
        chat.typingUntil > new Date() &&
        chat.typingBy.toString() !== userId.toString()
          ? chat.typingUntil
          : null;

      return {
        id: chat._id,
        contact: {
          id: otherParticipant?._id,
          username: otherParticipant?.username || 'Unknown',
          displayName: otherParticipant?.displayName || otherParticipant?.username || 'Safe User',
          avatarUrl: otherParticipant?.avatarUrl || '',
          initials: (
            (otherParticipant?.displayName || otherParticipant?.username || 'SU')
              .substring(0, 2)
              .toUpperCase()
          ),
          // Presence: heartbeat endpoint refreshes lastActiveDate every ~30s.
          // Online = active within the last 90 seconds.
          lastSeen: otherParticipant?.lastActiveDate || null,
          isOnline: otherParticipant?.lastActiveDate
            ? Date.now() - new Date(otherParticipant.lastActiveDate).getTime() < 90000
            : false,
        },
        lastMessage: {
          id: chat.lastMessage?._id || null,
          preview: chat.lastMessagePreview || chat.lastMessage?.text || '',
          timestamp: chat.lastMessageAt,
          isOutgoing: chat.lastMessageSender?.toString() === userId.toString(),
          isRead: chat.lastMessage?.isRead || false,
        },
        unreadCount,
        isMuted,
        isPinned: !!isPinned,
        isArchived: !!isArchived,
        contactIsTyping: !!otherTypingUntil,
        contactTypingUntil: otherTypingUntil || null,
        selfDestructTimer: chat.selfDestructTimer || 0,
        folder: chat.folder,
        updatedAt: chat.updatedAt,
      };
    });

    res.status(200).json({
      success: true,
      count: formattedChats.length,
      archivedCount: totalArchived,
      conversations: formattedChats,
    });
  } catch (error) {
    console.error('[ChatController.getConversations] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Typing Indicator Signal
 * POST /api/chat/conversations/:chatId/typing
 * Body: { typing: true|false }
 * Called (throttled) while the user composes; sets a short TTL flag on the
 * chat and pushes a real-time SSE event to the other participant so their
 * app bar shows "typing...". Stops are broadcast when a message is sent.
 */
exports.signalTyping = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { chatId } = req.params;
    const typing = req.body?.typing === true;

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    const isParticipant = chat.participants.some(
      (p) => p.toString() === userId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Access denied' });
    }

    const until = typing ? new Date(Date.now() + 5000) : null;
    chat.typingBy = typing ? userId : null;
    chat.typingUntil = until;
    await chat.save();

    // Real-time push (same-instance instant; db-sync + delta poll cover the
    // cross-instance serverless case).
    sseService.broadcastTyping(
      {
        chatId: chat._id,
        userId,
        typing,
        until,
      },
      chat.participants
    );

    res.status(200).json({ success: true, typing, until });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Presence Heartbeat
 * PATCH /api/chat/presence/heartbeat
 * Called by the app every ~30s while it is open; keeps lastActiveDate fresh
 * so contacts see "Active now" instead of a stale last-seen.
 */
exports.heartbeatPresence = async (req, res) => {
  try {
    await User.updateOne(
      { _id: req.user.userId },
      { $set: { lastActiveDate: new Date() } }
    );
    res.status(200).json({ success: true, timestamp: new Date().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get or Create 1-on-1 Conversation
 * POST /api/chat/conversations
 */
exports.getOrCreateConversation = async (req, res) => {
  try {
    const currentUserId = req.user.userId;
    const { recipientId } = req.body;

    if (!recipientId) {
      return res.status(400).json({ error: 'recipientId is required' });
    }

    if (currentUserId.toString() === recipientId.toString()) {
      return res.status(400).json({ error: 'Cannot create a chat with yourself' });
    }

    // Verify recipient exists
    const recipient = await User.findById(recipientId);
    if (!recipient) {
      return res.status(404).json({ error: 'Recipient user not found' });
    }

    // Check if conversation already exists between these 2 users
    let chat = await PrivateChat.findOne({
      participants: { $all: [currentUserId, recipientId], $size: 2 },
    }).populate('participants', 'username displayName avatarUrl');

    if (!chat) {
      chat = await PrivateChat.create({
        participants: [currentUserId, recipientId],
        unreadCounts: new Map(),
      });
      chat = await chat.populate('participants', 'username displayName avatarUrl');
    }

    res.status(200).json({ success: true, conversation: chat });
  } catch (error) {
    console.error('[ChatController.getOrCreateConversation] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Get Messages in Conversation (Screenshots 12 & 14)
 * GET /api/chat/conversations/:chatId/messages
 */
exports.getMessages = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;
    const { limit = 50, before, since } = req.query;

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    // Verify participant
    const isParticipant = chat.participants.some(
      (p) => p.toString() === userId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Access denied to this conversation' });
    }

    // Auto-purge any expired self-destructing messages
    await Message.deleteMany({
      chatId,
      expiresAt: { $ne: null, $lt: new Date() },
    });

    const messageQuery = { chatId };
    let chronological;

    if (since) {
      const sinceDate = new Date(since);
      // Delta fetch must also redeliver messages whose READ state changed:
      // 1) brand-new messages (timestamp > since)
      // 2) our OWN messages still marked unread — they keep coming back
      //    until the other side reads them, so blue ticks never get stuck
      //    even when SSE read-receipts are missed.
      messageQuery.$or = [
        { timestamp: { $gt: sinceDate } },
        { senderId: userId, isRead: false },
      ];
      chronological = await Message.find(messageQuery)
        .populate('replyTo', 'text senderId imageUrl')
        .sort({ timestamp: 1 })
        .limit(Number(limit))
        .lean();
    } else {
      if (before) {
        messageQuery.timestamp = { $lt: new Date(before) };
      }

      const descMessages = await Message.find(messageQuery)
        .populate('replyTo', 'text senderId imageUrl')
        .sort({ timestamp: -1 })
        .limit(Number(limit))
        .lean();

      // Reverse to chronological order (earliest to latest)
      chronological = descMessages.reverse();
    }

    // Mark unread messages received from the other user as read
    const unreadMessageIds = chronological
      .filter((m) => m.senderId.toString() !== userId.toString() && !m.isRead)
      .map((m) => m._id);

    if (unreadMessageIds.length > 0) {
      await Message.updateMany(
        { _id: { $in: unreadMessageIds } },
        { $set: { isRead: true, readAt: new Date() } }
      );

      // Reset unread count for current user
      if (chat.unreadCounts) {
        chat.unreadCounts.set(userId.toString(), 0);
        await chat.save();
      }

      // Broadcast read receipt via SSE to other participant
      sseService.broadcastReadReceipt(
        {
          chatId,
          readBy: userId,
          messageIds: unreadMessageIds,
          timestamp: new Date().toISOString(),
        },
        chat.participants
      );
    }

    let pinnedMsg = null;
    if (chat.pinnedMessage) {
      pinnedMsg = await Message.findById(chat.pinnedMessage).populate('replyTo', 'text senderId imageUrl');
    }

    // Live typing flag (cross-instance fallback for the SSE push): only
    // meaningful while the flag is unexpired and set by the OTHER user.
    const otherIsTyping =
      chat.typingBy &&
      chat.typingUntil &&
      chat.typingUntil > new Date() &&
      chat.typingBy.toString() !== userId.toString()
        ? { userId: chat.typingBy.toString(), until: chat.typingUntil }
        : null;

    res.status(200).json({
      success: true,
      count: chronological.length,
      messages: chronological,
      pinnedMessage: pinnedMsg,
      selfDestructTimer: chat.selfDestructTimer || 0,
      typingIndicator: otherIsTyping,
    });
  } catch (error) {
    console.error('[ChatController.getMessages] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Send Message & SSE Real-Time Broadcast (Screenshots 12 & 14)
 * POST /api/chat/messages
 */
exports.sendMessage = async (req, res) => {
  try {
    const senderId = req.user.userId;
    const {
      chatId,
      text = '',
      imageUrl,
      fileUrl,
      fileName,
      fileSize,
      fileMimeType,
      replyTo,
      messageType = 'text',
      voiceDuration = 0,
    } = req.body;

    const trimmedText = typeof text === 'string' ? text.trim() : '';

    if (!chatId || (!trimmedText && !imageUrl && !fileUrl && messageType !== 'voice')) {
      return res.status(400).json({ error: 'chatId and either text, imageUrl, fileUrl or voice are required' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    // Verify sender is participant
    const isParticipant = chat.participants.some(
      (p) => p.toString() === senderId.toString()
    );
    if (!isParticipant) {
      return res.status(403).json({ error: 'Not authorized in this conversation' });
    }

    // Calculate self-destruct expiry if enabled
    let expiresAt = null;
    if (chat.selfDestructTimer && chat.selfDestructTimer > 0) {
      expiresAt = new Date(Date.now() + chat.selfDestructTimer * 1000);
    }

    const message = await Message.create({
      chatId,
      senderId,
      text: trimmedText || (messageType === 'voice' ? `🎤 Voice message (${voiceDuration || 2}s)` : ''),
      imageUrl: imageUrl || null,
      fileUrl: fileUrl || null,
      fileName: fileName || null,
      fileSize: fileSize != null ? Number(fileSize) : null,
      fileMimeType: fileMimeType || null,
      messageType,
      voiceDuration: Number(voiceDuration) || 0,
      replyTo: mongoose.Types.ObjectId.isValid(replyTo) ? replyTo : null,
      isRead: false,
      timestamp: new Date(),
      expiresAt,
    });

    const populatedMessage = await message.populate('replyTo', 'text senderId imageUrl');

    // Update conversation metadata
    const recipientId = chat.participants.find(
      (p) => p.toString() !== senderId.toString()
    );

    const recipientIdStr = recipientId ? recipientId.toString() : '';
    const currentUnread = chat.unreadCounts?.get(recipientIdStr) || 0;

    if (!chat.unreadCounts) {
      chat.unreadCounts = new Map();
    }
    chat.unreadCounts.set(recipientIdStr, currentUnread + 1);

    let preview = trimmedText;
    if (messageType === 'voice') {
      preview = '🎤 Voice message';
    } else if (imageUrl) {
      preview = trimmedText ? '📷 ' + trimmedText : '📷 Photo';
    } else if (fileUrl) {
      const fName = fileName || 'Document';
      preview = trimmedText ? '📎 ' + trimmedText : '📎 ' + fName;
    }

    chat.lastMessage = message._id;
    chat.lastMessageAt = message.timestamp;
    chat.lastMessagePreview = preview.length > 80 ? preview.substring(0, 80) + '...' : preview;
    chat.lastMessageSender = senderId;
    // Sending a message clears any live typing indicator for this sender
    chat.typingBy = null;
    chat.typingUntil = null;
    await chat.save();

    // Broadcast in real-time via SSE to participants
    sseService.broadcastNewMessage(populatedMessage, chat.participants);

    // Send instant FCM push notification to recipient device (works even if app is closed!)
    if (recipientId) {
      try {
        const recUser = await User.findById(recipientId).select('fcmToken username displayName');
        if (recUser && recUser.fcmToken) {
          await fcmService.sendStealthNotification(recUser.fcmToken, {
            chatId: chat._id,
            senderName: req.user.username || 'Safe User',
          });
        }
      } catch (err) {
        console.error('[FCM push error]:', err.message);
      }
    }

    res.status(201).json({
      success: true,
      message: populatedMessage,
    });
  } catch (error) {
    console.error('[ChatController.sendMessage] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Mark Conversation Messages as Read
 * PATCH /api/chat/messages/read
 */
exports.markAsRead = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { chatId } = req.body;

    if (!chatId) {
      return res.status(400).json({ error: 'chatId is required' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    // Mark unread messages sent by others as read
    const unreadIds = await Message.find({
      chatId,
      senderId: { $ne: userId },
      isRead: false,
    }).distinct('_id');

    const result = await Message.updateMany(
      { _id: { $in: unreadIds } },
      { $set: { isRead: true, readAt: new Date() } }
    );

    // Reset unread count for user
    if (chat.unreadCounts) {
      chat.unreadCounts.set(userId.toString(), 0);
      await chat.save();
    }

    // Broadcast read receipt to update double checkmarks in UI.
    // messageIds are REQUIRED — clients only flip the ticks for the ids
    // listed here, otherwise the receipt does nothing.
    sseService.broadcastReadReceipt(
      {
        chatId,
        readBy: userId,
        messageIds: unreadIds.map((id) => id.toString()),
        readAt: new Date().toISOString(),
      },
      chat.participants
    );

    res.status(200).json({
      success: true,
      modifiedCount: result.modifiedCount,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Add Emoji Reaction to Message (Matches Screenshots 12 & 14)
 * POST /api/chat/messages/:messageId/react
 */
exports.addReaction = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { messageId } = req.params;
    const { emoji = '❤️' } = req.body;

    const message = await Message.findById(messageId);
    if (!message) {
      return res.status(404).json({ error: 'Message not found' });
    }

    // Check if user already reacted with this emoji
    const existingIndex = message.reactions.findIndex(
      (r) => r.user.toString() === userId.toString() && r.emoji === emoji
    );

    if (existingIndex > -1) {
      message.reactions.splice(existingIndex, 1); // Remove reaction if clicked again
    } else {
      message.reactions.push({ user: userId, emoji });
    }

    await message.save();

    // Broadcast reaction update via SSE
    const chat = await PrivateChat.findById(message.chatId).select('participants');
    if (chat) {
      sseService.broadcastReaction(
        {
          messageId: message._id,
          chatId: message.chatId,
          reactions: message.reactions,
        },
        chat.participants
      );
    }

    res.status(200).json({
      success: true,
      reactions: message.reactions,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Server-Sent Events (SSE) Stream Endpoint (Serverless & Multi-Instance Aware)
 * GET /api/chat/stream
 */
exports.streamChatSSE = async (req, res) => {
  const userId = req.user.userId;
  const { chatId, since } = req.query;

  // Set SSE Headers
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
    'Access-Control-Allow-Origin': '*',
  });

  // Register client in in-memory SSE service (for same-instance instant delivery)
  const removeClient = sseService.addClient(userId, res, chatId);

  // Dedupe guard: messages can reach this client through both the
  // same-instance listener and the DB sync poll — deliver each id once.
  const sentIds = new Set();
  const rememberSent = (id) => {
    sentIds.add(id);
    if (sentIds.size > 500) {
      sentIds.clear();
    }
  };

  // Cross-instance database sync (Crucial for Vercel Serverless):
  // Since serverless functions run across separate isolated instances,
  // we poll MongoDB every second to bridge instances and guarantee delivery.
  // `since` lets a reconnecting client tell us its newest message timestamp,
  // so nothing that arrived while the stream was down gets missed.
  let lastCheckedTime = since ? new Date(since) : new Date();
  let isChecking = false;

  // Snapshot this user's chat ids once — used to push same-instance
  // broadcasts instantly (sender and receiver on the same warm lambda).
  let userChatIds = new Set();
  try {
    const userChats = await PrivateChat.find({ participants: userId })
      .select('_id')
      .lean();
    userChatIds = new Set(userChats.map((c) => c._id.toString()));
  } catch (err) {
    // Non-fatal: DB sync poll still covers delivery.
  }

  // Instant push for messages broadcast on THIS instance (no 1s wait).
  const onSameInstanceMessage = (msg) => {
    if (!msg || !msg.chatId) return;
    // Our own outgoing messages already appear via HTTP response
    if (msg.senderId && msg.senderId.toString() === userId) return;
    const cid = msg.chatId.toString();
    if (!userChatIds.has(cid)) return;
    const mid = msg._id ? msg._id.toString() : null;
    if (!mid || sentIds.has(mid)) return;
    if (chatId && chatId !== cid) return;
    rememberSent(mid);
    sseService.sendEventToClient(res, 'new_message', msg);
  };
  sseService.on('new_message', onSameInstanceMessage);

  // Same-instance read receipts: flip the sender's blue ticks instantly
  // instead of waiting for the DB sync poll.
  const onSameInstanceReadReceipt = (receipt) => {
    if (!receipt || !receipt.chatId || !receipt.readBy) return;
    if (receipt.readBy.toString() === userId) return; // our own receipt
    const cid = receipt.chatId.toString();
    if (!userChatIds.has(cid)) return;
    if (chatId && chatId !== cid) return;
    const ids = Array.isArray(receipt.messageIds) ? receipt.messageIds : [];
    if (ids.length === 0) return;
    sseService.sendEventToClient(res, 'message_read', {
      chatId: cid,
      messageIds: ids,
      timestamp: receipt.readAt || new Date().toISOString(),
    });
  };
  sseService.on('message_read', onSameInstanceReadReceipt);

  // Same-instance typing indicator: forward to the OTHER participant only.
  const onSameInstanceTyping = (event) => {
    if (!event || !event.chatId || !event.userId) return;
    if (event.userId.toString() === userId) return; // our own typing
    const cid = event.chatId.toString();
    if (!userChatIds.has(cid)) return;
    if (chatId && chatId !== cid) return;
    sseService.sendEventToClient(res, 'typing', {
      chatId: cid,
      userId: event.userId.toString(),
      typing: !!event.typing,
      until: event.until || null,
    });
  };
  sseService.on('typing', onSameInstanceTyping);

  const dbSyncInterval = setInterval(async () => {
    if (isChecking) return;
    isChecking = true;

    try {
      const now = new Date();

      // 1. Find user's active conversations
      const queryChats = { participants: userId };
      if (chatId && mongoose.Types.ObjectId.isValid(chatId)) {
        queryChats._id = chatId;
      }
      const userChats = await PrivateChat.find(queryChats).select('_id');
      const chatIds = userChats.map((c) => c._id);

      if (chatIds.length > 0) {
        // 2. Check for new messages from others since lastCheckedTime
        const newMessages = await Message.find({
          chatId: { $in: chatIds },
          senderId: { $ne: userId },
          createdAt: { $gt: lastCheckedTime },
        })
          .populate('replyTo', 'text senderId')
          .sort({ createdAt: 1 });

        for (const msg of newMessages) {
          const mid = msg._id.toString();
          if (sentIds.has(mid)) continue;
          rememberSent(mid);
          sseService.sendEventToClient(res, 'new_message', msg);
        }

        // 3. Check for read status changes on messages sent by this user
        const recentlyReadMessages = await Message.find({
          chatId: { $in: chatIds },
          senderId: userId,
          isRead: true,
          readAt: { $gt: lastCheckedTime },
        }).select('_id chatId readAt');

        if (recentlyReadMessages.length > 0) {
          const chatGroups = {};
          for (const m of recentlyReadMessages) {
            const cid = m.chatId.toString();
            if (!chatGroups[cid]) chatGroups[cid] = [];
            chatGroups[cid].push(m._id);
          }
          for (const [cId, msgIds] of Object.entries(chatGroups)) {
            sseService.sendEventToClient(res, 'message_read', {
              chatId: cId,
              messageIds: msgIds,
              timestamp: now.toISOString(),
            });
          }
        }
      }

      lastCheckedTime = now;
    } catch (err) {
      // Quietly log and continue
    } finally {
      isChecking = false;
    }
  }, 1000);

  // Keep the same-instance listeners scoped to this connection's lifetime.
  const cleanup = () => {
    clearInterval(dbSyncInterval);
    sseService.off('new_message', onSameInstanceMessage);
    sseService.off('message_read', onSameInstanceReadReceipt);
    sseService.off('typing', onSameInstanceTyping);
    removeClient();
    res.end();
  };

  req.on('close', cleanup);
  res.on('close', cleanup);
};

/**
 * Ghost Notification Polling Fallback (PRD Section 2)
 * For Flutter `workmanager` background task
 * GET /api/chat/poll
 */
exports.pollGhostNotifications = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { since } = req.query;

    const sinceDate = since ? new Date(since) : new Date(Date.now() - 3600000);

    const chats = await PrivateChat.find({ participants: userId }).select('_id');
    const chatIds = chats.map((c) => c._id);

    const unreadMessages = await Message.find({
      chatId: { $in: chatIds },
      senderId: { $ne: userId },
      isRead: false,
      timestamp: { $gt: sinceDate },
    })
      .select('_id')
      .sort({ timestamp: -1 })
      .lean();

    const disguisedPrompt = fcmService.getRandomGhostPrompt();

    res.status(200).json({
      success: true,
      hasNewMessages: unreadMessages.length > 0,
      unreadCount: unreadMessages.length,
      // Disguised dynamic dummy blog prompt (Stealth engine)
      disguisedNotification: disguisedPrompt,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Clear Chat History (Telegram 3-Dots Menu)
 * DELETE /api/chat/conversations/:chatId/messages
 */
exports.clearChatHistory = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, message: 'Chat history cleared (Mock)' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    if (!chat.participants.some((p) => p.toString() === userId.toString())) {
      return res.status(403).json({ error: 'Not authorized in this conversation' });
    }

    // Delete all messages in this conversation
    const result = await Message.deleteMany({ chatId });

    // Reset preview
    chat.lastMessage = null;
    chat.lastMessagePreview = '';
    chat.lastMessageSender = null;
    await chat.save();

    res.status(200).json({
      success: true,
      message: 'Chat history cleared successfully',
      deletedCount: result.deletedCount,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Delete Entire Conversation (Telegram 3-Dots Menu)
 * DELETE /api/chat/conversations/:chatId
 */
exports.deleteConversation = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, message: 'Conversation deleted (Mock)' });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    if (!chat.participants.some((p) => p.toString() === userId.toString())) {
      return res.status(403).json({ error: 'Not authorized' });
    }

    // Delete all messages and conversation
    await Message.deleteMany({ chatId });
    await PrivateChat.findByIdAndDelete(chatId);

    res.status(200).json({
      success: true,
      message: 'Conversation deleted successfully',
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Mute Conversation
 * PATCH /api/chat/conversations/:chatId/mute
 */
exports.toggleMute = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, isMuted: true });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) {
      return res.status(404).json({ error: 'Conversation not found' });
    }

    const index = chat.mutedBy ? chat.mutedBy.indexOf(userId) : -1;
    let isMuted = false;

    if (!chat.mutedBy) {
      chat.mutedBy = [];
    }

    if (index > -1) {
      chat.mutedBy.splice(index, 1);
    } else {
      chat.mutedBy.push(userId);
      isMuted = true;
    }

    await chat.save();

    res.status(200).json({
      success: true,
      isMuted,
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Archive Conversation
 * PATCH /api/chat/conversations/:chatId/archive
 */
exports.toggleArchive = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, isArchived: true });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) return res.status(404).json({ error: 'Conversation not found' });

    if (!chat.archivedBy) chat.archivedBy = [];
    const index = chat.archivedBy.findIndex((id) => id.toString() === userId.toString());
    let isArchived = false;

    if (index > -1) {
      chat.archivedBy.splice(index, 1);
    } else {
      chat.archivedBy.push(userId);
      isArchived = true;
    }
    await chat.save();
    res.status(200).json({ success: true, isArchived });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Pin Conversation to Top of Chat List
 * PATCH /api/chat/conversations/:chatId/pin
 */
exports.togglePinChat = async (req, res) => {
  try {
    const { chatId } = req.params;
    const userId = req.user.userId;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, isPinned: true });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) return res.status(404).json({ error: 'Conversation not found' });

    if (!chat.pinnedBy) chat.pinnedBy = [];
    const index = chat.pinnedBy.findIndex((id) => id.toString() === userId.toString());
    let isPinned = false;

    if (index > -1) {
      chat.pinnedBy.splice(index, 1);
    } else {
      chat.pinnedBy.push(userId);
      isPinned = true;
    }
    await chat.save();
    res.status(200).json({ success: true, isPinned });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Toggle Pin Message inside Conversation
 * PATCH /api/chat/conversations/:chatId/pin-message
 */
exports.togglePinMessage = async (req, res) => {
  try {
    const { chatId } = req.params;
    const { messageId } = req.body;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, pinnedMessage: null });
    }

    const chat = await PrivateChat.findById(chatId);
    if (!chat) return res.status(404).json({ error: 'Conversation not found' });

    if (chat.pinnedMessage && chat.pinnedMessage.toString() === messageId) {
      chat.pinnedMessage = null;
      if (mongoose.Types.ObjectId.isValid(messageId)) {
        await Message.findByIdAndUpdate(messageId, { isPinned: false });
      }
    } else {
      if (chat.pinnedMessage && mongoose.Types.ObjectId.isValid(chat.pinnedMessage)) {
        await Message.findByIdAndUpdate(chat.pinnedMessage, { isPinned: false });
      }
      chat.pinnedMessage = messageId;
      if (mongoose.Types.ObjectId.isValid(messageId)) {
        await Message.findByIdAndUpdate(messageId, { isPinned: true });
      }
    }
    await chat.save();

    let pinnedMsg = null;
    if (chat.pinnedMessage) {
      pinnedMsg = await Message.findById(chat.pinnedMessage).populate('replyTo', 'text senderId imageUrl');
    }

    res.status(200).json({ success: true, pinnedMessage: pinnedMsg });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Delete Single Message
 * DELETE /api/chat/messages/:messageId
 */
exports.deleteMessage = async (req, res) => {
  try {
    const { messageId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(messageId)) {
      return res.status(200).json({ success: true, messageId });
    }

    const msg = await Message.findById(messageId);
    if (!msg) return res.status(404).json({ error: 'Message not found' });

    const chatId = msg.chatId;
    await Message.findByIdAndDelete(messageId);

    // Update conversation if needed
    const lastRemaining = await Message.findOne({ chatId }).sort({ timestamp: -1 });
    let remainingPreview = lastRemaining?.text || '';
    if (!remainingPreview && lastRemaining?.imageUrl) {
      remainingPreview = '📷 Photo';
    } else if (!remainingPreview && lastRemaining?.fileUrl) {
      remainingPreview = '📎 ' + (lastRemaining.fileName || 'Document');
    }
    await PrivateChat.findByIdAndUpdate(chatId, {
      lastMessage: lastRemaining?._id || null,
      lastMessagePreview: remainingPreview,
      lastMessageAt: lastRemaining?.timestamp || new Date(),
    });

    res.status(200).json({ success: true, messageId });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Set Self-Destruct Timer for Chat
 * PATCH /api/chat/conversations/:chatId/timer
 */
exports.setSelfDestructTimer = async (req, res) => {
  try {
    const { chatId } = req.params;
    const { seconds = 0 } = req.body;

    if (!mongoose.Types.ObjectId.isValid(chatId)) {
      return res.status(200).json({ success: true, selfDestructTimer: Number(seconds) });
    }

    const chat = await PrivateChat.findByIdAndUpdate(
      chatId,
      { selfDestructTimer: Number(seconds) },
      { new: true }
    );
    if (!chat) return res.status(404).json({ error: 'Conversation not found' });

    res.status(200).json({ success: true, selfDestructTimer: chat.selfDestructTimer });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};
