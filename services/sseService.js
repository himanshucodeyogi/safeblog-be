const { EventEmitter } = require('events');

class SSEService extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(200);
    // Map of userId -> Set of response objects (supports multiple devices/tabs per user)
    this.clients = new Map();
  }

  /**
   * Register a new SSE connection for a user
   */
  addClient(userId, res, chatId = null) {
    if (!this.clients.has(userId)) {
      this.clients.set(userId, new Set());
    }

    const clientObj = { res, chatId };
    this.clients.get(userId).add(clientObj);

    // Initial handshake
    this.sendEventToClient(res, 'connected', {
      status: 'connected',
      userId,
      chatId: chatId || 'all',
      timestamp: new Date().toISOString(),
    });

    // Heartbeat every 20s to keep connection alive on Vercel
    const heartbeat = setInterval(() => {
      this.sendEventToClient(res, 'ping', { time: Date.now() });
    }, 20000);

    return () => {
      clearInterval(heartbeat);
      if (this.clients.has(userId)) {
        this.clients.get(userId).delete(clientObj);
        if (this.clients.get(userId).size === 0) {
          this.clients.delete(userId);
        }
      }
    };
  }

  /**
   * Format and send an event to a single HTTP response stream
   */
  sendEventToClient(res, eventName, data) {
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch (err) {
      console.error('[SSEService] Error writing event to client:', err.message);
    }
  }

  /**
   * Broadcast a new message to participants
   */
  broadcastNewMessage(message, participantIds = []) {
    this.emit('new_message', message, participantIds);

    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          // If client is filtering for a specific chat, deliver only if matched
          if (!client.chatId || client.chatId === message.chatId.toString()) {
            this.sendEventToClient(client.res, 'new_message', message);
          }
        }
      }
    });
  }

  /**
   * Broadcast a typing indicator event
   */
  broadcastTyping(typingEvent, participantIds = []) {
    this.emit('typing', typingEvent, participantIds);

    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          // Deliver unless the client is filtering for a different chat
          if (!client.chatId || client.chatId === typingEvent.chatId.toString()) {
            this.sendEventToClient(client.res, 'typing', typingEvent);
          }
        }
      }
    });
  }

  /**
   * Broadcast a message read receipt
   */
  broadcastReadReceipt(readReceipt, participantIds = []) {
    this.emit('message_read', readReceipt, participantIds);

    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          if (!client.chatId || client.chatId === readReceipt.chatId.toString()) {
            this.sendEventToClient(client.res, 'message_read', readReceipt);
          }
        }
      }
    });
  }

  /**
   * Broadcast an emoji reaction update
   */
  broadcastReaction(reactionData, participantIds = []) {
    this.emit('message_reaction', reactionData, participantIds);

    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          if (!client.chatId || client.chatId === reactionData.chatId.toString()) {
            this.sendEventToClient(client.res, 'message_reaction', reactionData);
          }
        }
      }
    });
  }

  /**
   * Broadcast a message edit (text rewritten by its sender inside the
   * 1-minute edit window).
   */
  broadcastMessageEdit(editData, participantIds = []) {
    this.emit('message_edit', editData, participantIds);
    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          if (!client.chatId || client.chatId === editData.chatId.toString()) {
            this.sendEventToClient(client.res, 'message_edit', editData);
          }
        }
      }
    });
  }

  /**
   * Broadcast a "message deleted" tombstone so open conversations remove the
   * bubble immediately instead of waiting for the next delta sync.
   */
  broadcastMessageDeleted(deleteData, participantIds = []) {
    this.emit('message_deleted', deleteData, participantIds);
    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          if (!client.chatId || client.chatId === deleteData.chatId.toString()) {
            this.sendEventToClient(client.res, 'message_deleted', deleteData);
          }
        }
      }
    });
  }

  /**
   * Broadcast a user's real-time online/offline presence change to contacts.
   *
   * `presenceEvent.hiddenFor` (optional list of user ids) marks recipients who
   * are not allowed to see the owner's last-seen time; they receive an
   * "offline / no last seen" payload instead of the real one.
   */
  broadcastPresence(presenceEvent, participantIds = []) {
    const base = presenceEvent || {};
    const hidden =
      Array.isArray(base.hiddenFor) && base.hiddenFor.length > 0
        ? new Set(base.hiddenFor.map((x) => x.toString()))
        : null;

    const clean = (source) => ({
      userId: source.userId,
      isOnline: !!source.isOnline,
      lastSeen: source.lastSeen || null,
      onlineUntil: source.onlineUntil || null,
      onlineTtlMs: source.onlineTtlMs || 0,
      lastSeenHidden: !!source.lastSeenHidden,
      timestamp: source.timestamp || new Date().toISOString(),
    });

    this.emit('presence', base, participantIds);

    participantIds.forEach((participantId) => {
      const pidStr = participantId.toString();
      if (this.clients.has(pidStr)) {
        const payload =
          hidden && hidden.has(pidStr)
            ? clean({
                ...base,
                isOnline: false,
                lastSeen: null,
                onlineUntil: null,
                onlineTtlMs: 0,
                lastSeenHidden: true,
              })
            : clean(base);
        const clientSet = this.clients.get(pidStr);
        for (const client of clientSet) {
          this.sendEventToClient(client.res, 'presence', payload);
        }
      }
    });
  }
}

const sseService = new SSEService();
module.exports = sseService;
