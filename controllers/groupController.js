/**
 * Group chats — create, invite/join, membership and moderation settings.
 *
 * Groups are `PrivateChat` documents with `isGroup: true` (see
 * `services/groupService.js`). They are joined ONLY through an invite code, so
 * there is no public discovery endpoint anywhere in this file.
 */
const mongoose = require('mongoose');
const { PrivateChat, User } = require('../models');
const groupService = require('../services/groupService');
const privacyService = require('../services/privacyService');

const USER_PUBLIC_FIELDS =
  'username displayName avatarUrl bio profileColor emojiStatus isBot';

const LINK_BASE = process.env.GROUP_INVITE_BASE || 'https://safebl.app/g';

function inviteLink(code) {
  return code ? `${LINK_BASE}/${code}` : null;
}

/** Serialize a group for a specific viewer, optionally with its members. */
function serializeGroup(chat, viewerId, { includeCode = false, members = null } = {}) {
  const base = groupService.serializeGroup(chat, { includeCode, viewerId });
  if (!base) return null;
  base.inviteLink = includeCode ? inviteLink(chat.groupJoinCode) : null;
  if (members) base.members = members;
  return base;
}

function serializeMembers(participants) {
  return (participants || [])
    .filter((p) => p && p._id)
    .map((p) => ({
      id: p._id,
      username: p.username || '',
      displayName: p.displayName || p.username || 'Safe User',
      avatarUrl: p.avatarUrl || '',
      profileColor: p.profileColor || '',
      emojiStatus: p.emojiStatus || '',
      isBot: !!p.isBot,
    }));
}

/** Load a group by id and assert the viewer is a member (else respond). */
async function loadGroupForMember(req, res, { populate = true } = {}) {
  const userId = req.user.userId;
  const { groupId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(groupId)) {
    res.status(400).json({ error: 'A valid groupId is required' });
    return null;
  }
  const query = PrivateChat.findOne({ _id: groupId, isGroup: true });
  const chat = populate
    ? await query.populate('participants', USER_PUBLIC_FIELDS)
    : await query;
  if (!chat) {
    res.status(404).json({ error: 'Group not found' });
    return null;
  }
  if (!chat.participants.some((p) => String(p._id || p) === String(userId))) {
    res.status(403).json({ error: 'You are not a member of this group' });
    return null;
  }
  return chat;
}

/**
 * POST /api/chat/groups
 * Body: { name, description?, avatarUrl?, visibility?, memberIds?,
 *         welcomeMessage?, wordFilter?, blockLinks?, onlyAdminsCanPost?, autoPin? }
 */
/** The ids among `memberIds` whose "Invites" privacy lets `userId` add them. */
async function invitableIds(userId, memberIds) {
  const ids = (Array.isArray(memberIds) ? memberIds : []).filter((id) =>
    mongoose.Types.ObjectId.isValid(id)
  );
  if (!ids.length) return [];
  const candidates = await User.find({ _id: { $in: ids } }).select('_id privacy');
  const contactIds = await privacyService.contactIdsFor(
    userId,
    candidates.map((u) => u._id)
  );
  return candidates
    .filter((u) =>
      privacyService.canView(u.privacy, 'invites', userId, {
        isContact: contactIds.has(u._id.toString()),
      })
    )
    .map((u) => u._id.toString());
}

exports.createGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const body = req.body || {};
    const name = String(body.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Group name is required' });
    if (name.length > 100) {
      return res.status(400).json({ error: 'Group name cannot exceed 100 characters' });
    }

    let chat = await groupService.createGroup({
      ownerId: userId,
      name,
      description: body.description,
      avatarUrl: body.avatarUrl,
      visibility: body.visibility,
      memberIds: await invitableIds(userId, body.memberIds),
      welcomeMessage: body.welcomeMessage,
      wordFilter: body.wordFilter,
      blockLinks: body.blockLinks,
      onlyAdminsCanPost: body.onlyAdminsCanPost,
      autoPin: body.autoPin,
    });

    chat = await chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(201).json({
      success: true,
      group: serializeGroup(chat, userId, {
        includeCode: true,
        members: serializeMembers(chat.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.createGroup] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * POST /api/chat/groups/join
 * Body: { code } — accepts a raw invite code or a full invite link.
 */
exports.joinGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { code } = req.body || {};
    const result = await groupService.joinGroup({ userId, code });
    const chat = await result.chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(200).json({
      success: true,
      alreadyMember: result.alreadyMember,
      group: serializeGroup(chat, userId, {
        includeCode: false,
        members: serializeMembers(chat.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.joinGroup] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * GET /api/chat/groups — every group the caller belongs to.
 */
exports.listGroups = async (req, res) => {
  try {
    const userId = req.user.userId;
    const groups = await PrivateChat.find({ isGroup: true, participants: userId })
      .sort({ lastMessageAt: -1 })
      .lean();
    res.status(200).json({
      success: true,
      count: groups.length,
      groups: groups.map((g) =>
        groupService.serializeGroup(g, { viewerId: userId })
      ),
    });
  } catch (error) {
    console.error('[GroupController.listGroups] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * GET /api/chat/groups/:groupId — group info + members.
 */
exports.getGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res);
    if (!chat) return;
    const isAdmin = groupService.isAdmin(chat, userId);
    res.status(200).json({
      success: true,
      group: serializeGroup(chat, userId, {
        includeCode: isAdmin,
        members: serializeMembers(chat.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.getGroup] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * PATCH /api/chat/groups/:groupId — admins update the group.
 */
exports.updateGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    if (!groupService.isAdmin(chat, userId)) {
      return res.status(403).json({ error: 'Only admins can edit this group' });
    }

    const body = req.body || {};
    if (body.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) return res.status(400).json({ error: 'Group name cannot be empty' });
      chat.groupName = name.slice(0, 100);
    }
    if (body.description !== undefined) {
      chat.groupDescription = String(body.description || '').trim().slice(0, 500);
    }
    if (body.avatarUrl !== undefined) {
      chat.groupAvatarUrl = String(body.avatarUrl || '').trim();
    }
    if (body.visibility !== undefined) {
      chat.groupVisibility = body.visibility === 'public' ? 'public' : 'private';
    }

    const settings = body.settings || {};
    if (settings.welcomeMessage !== undefined) {
      chat.groupSettings.welcomeMessage = String(settings.welcomeMessage || '')
        .trim()
        .slice(0, 500);
    }
    if (settings.wordFilter !== undefined) {
      chat.groupSettings.wordFilter = (Array.isArray(settings.wordFilter)
        ? settings.wordFilter
        : []
      )
        .map((w) => String(w || '').trim())
        .filter(Boolean)
        .slice(0, 100);
    }
    if (settings.blockLinks !== undefined) {
      chat.groupSettings.blockLinks = !!settings.blockLinks;
    }
    if (settings.onlyAdminsCanPost !== undefined) {
      chat.groupSettings.onlyAdminsCanPost = !!settings.onlyAdminsCanPost;
    }
    if (settings.autoPin !== undefined) {
      chat.groupSettings.autoPin = !!settings.autoPin;
    }

    await chat.save();
    const populated = await chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(200).json({
      success: true,
      group: serializeGroup(populated, userId, {
        includeCode: true,
        members: serializeMembers(populated.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.updateGroup] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * POST /api/chat/groups/:groupId/members — admin adds members.
 * Body: { userIds: [...] } — the added users must already exist.
 */
exports.addMembers = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    if (!groupService.isAdmin(chat, userId)) {
      return res.status(403).json({ error: 'Only admins can add members' });
    }

    const ids = (Array.isArray(req.body?.userIds) ? req.body.userIds : []).filter(
      (id) => mongoose.Types.ObjectId.isValid(id)
    );
    if (!ids.length) {
      return res.status(400).json({ error: 'At least one valid userId is required' });
    }
    if (chat.participants.length + ids.length > groupService.MAX_MEMBERS) {
      return res.status(400).json({ error: 'This group is full' });
    }

    const existing = new Set(chat.participants.map((p) => String(p)));
    const toAdd = ids.filter((id) => !existing.has(String(id)));
    const notAllowed = [];
    if (toAdd.length) {
      const candidates = await User.find({ _id: { $in: toAdd } }).select(
        '_id privacy'
      );
      // Privacy: honour each person's "Who can invite me to groups" audience.
      const contactIds = await privacyService.contactIdsFor(
        userId,
        candidates.map((u) => u._id)
      );
      const validUsers = candidates.filter((u) => {
        const allowed = privacyService.canView(
          u.privacy,
          'invites',
          userId,
          { isContact: contactIds.has(u._id.toString()) }
        );
        if (!allowed) notAllowed.push(u._id.toString());
        return allowed;
      });
      const validIds = validUsers.map((u) => u._id);
      if (validIds.length) {
        chat.participants.push(...validIds);
        await chat.save();
      }
    }

    const populated = await chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(200).json({
      success: true,
      notAllowed,
      group: serializeGroup(populated, userId, {
        includeCode: true,
        members: serializeMembers(populated.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.addMembers] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * DELETE /api/chat/groups/:groupId/members/:memberId — admin removes a member.
 */
exports.removeMember = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    try {
      await groupService.removeMember({
        chat,
        actorId: userId,
        memberId: req.params.memberId,
      });
    } catch (err) {
      return res.status(403).json({ error: err.message });
    }
    const populated = await chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(200).json({
      success: true,
      group: serializeGroup(populated, userId, {
        includeCode: true,
        members: serializeMembers(populated.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.removeMember] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * POST /api/chat/groups/:groupId/admins — admin promotes/demotes a member.
 * Body: { userId, action: 'promote' | 'demote' }
 */
exports.setAdmin = async (req, res) => {
  try {
    const userId = req.user.userId;
    const { userId: targetId, action } = req.body || {};
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    if (!groupService.isAdmin(chat, userId)) {
      return res.status(403).json({ error: 'Only admins can manage admins' });
    }
    if (!mongoose.Types.ObjectId.isValid(targetId)) {
      return res.status(400).json({ error: 'A valid userId is required' });
    }
    const isMember = chat.participants.some((p) => String(p) === String(targetId));
    if (!isMember) {
      return res.status(400).json({ error: 'That user is not in this group' });
    }
    if (String(targetId) === String(chat.groupCreatedBy) && action === 'demote') {
      return res.status(400).json({ error: 'The group owner is always an admin' });
    }

    if (action === 'promote') {
      if (!groupService.isAdmin(chat, targetId)) chat.groupAdmins.push(targetId);
    } else if (action === 'demote') {
      chat.groupAdmins = chat.groupAdmins.filter((a) => String(a) !== String(targetId));
    } else {
      return res.status(400).json({ error: "action must be 'promote' or 'demote'" });
    }

    await chat.save();
    const populated = await chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(200).json({
      success: true,
      group: serializeGroup(populated, userId, {
        includeCode: true,
        members: serializeMembers(populated.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.setAdmin] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * POST /api/chat/groups/:groupId/invite/rotate — admin issues a new invite code.
 */
exports.rotateInvite = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    if (!groupService.isAdmin(chat, userId)) {
      return res.status(403).json({ error: 'Only admins can reset the invite link' });
    }
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        chat.groupJoinCode = groupService.generateJoinCode();
        await chat.save();
        break;
      } catch (err) {
        if (err && err.code === 11000 && attempt < 4) continue;
        throw err;
      }
    }
    const populated = await chat.populate('participants', USER_PUBLIC_FIELDS);
    res.status(200).json({
      success: true,
      group: serializeGroup(populated, userId, {
        includeCode: true,
        members: serializeMembers(populated.participants),
      }),
    });
  } catch (error) {
    console.error('[GroupController.rotateInvite] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * POST /api/chat/groups/:groupId/leave — the caller leaves the group.
 * The owner cannot leave; they must delete the group or hand it over.
 */
exports.leaveGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    if (String(chat.groupCreatedBy) === String(userId)) {
      return res.status(400).json({
        error: 'The owner cannot leave. Delete the group or transfer ownership.',
      });
    }
    chat.participants = chat.participants.filter((p) => String(p) !== String(userId));
    chat.groupAdmins = chat.groupAdmins.filter((a) => String(a) !== String(userId));
    await chat.save();
    await groupService.postSystemMessage(chat, userId, 'A member left the group');
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[GroupController.leaveGroup] Error:', error);
    res.status(400).json({ error: error.message });
  }
};

/**
 * DELETE /api/chat/groups/:groupId — the owner deletes the whole group.
 */
exports.deleteGroup = async (req, res) => {
  try {
    const userId = req.user.userId;
    const chat = await loadGroupForMember(req, res, { populate: false });
    if (!chat) return;
    if (String(chat.groupCreatedBy) !== String(userId)) {
      return res.status(403).json({ error: 'Only the owner can delete this group' });
    }
    await PrivateChat.deleteOne({ _id: chat._id });
    res.status(200).json({ success: true });
  } catch (error) {
    console.error('[GroupController.deleteGroup] Error:', error);
    res.status(500).json({ error: error.message });
  }
};
