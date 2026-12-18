const User = require('./User');
const DecoyBlog = require('./DecoyBlog');
const BlogComment = require('./BlogComment');
const BlogNotification = require('./BlogNotification');
const PrivateChat = require('./PrivateChat');
const Message = require('./Message');
const Status = require('./Status');
const StatusView = require('./StatusView');
const StatusInteraction = require('./StatusInteraction');
const ScheduledJob = require('./ScheduledJob');
const MessageTemplate = require('./MessageTemplate');
const DeviceSession = require('./DeviceSession');
const CallLog = require('./CallLog');
const CallSignal = require('./CallSignal');
const AbuseReport = require('./AbuseReport');

module.exports = {
  User,
  Users: User,
  DecoyBlog,
  DecoyBlogs: DecoyBlog,
  BlogComment,
  BlogComments: BlogComment,
  BlogNotification,
  BlogNotifications: BlogNotification,
  PrivateChat,
  PrivateChats: PrivateChat,
  Message,
  Messages: Message,
  Status,
  Statuses: Status,
  StatusView,
  StatusViews: StatusView,
  StatusInteraction,
  StatusInteractions: StatusInteraction,
  ScheduledJob,
  ScheduledJobs: ScheduledJob,
  MessageTemplate,
  MessageTemplates: MessageTemplate,
  DeviceSession,
  DeviceSessions: DeviceSession,
  CallLog,
  CallLogs: CallLog,
  CallSignal,
  CallSignals: CallSignal,
  AbuseReport,
  AbuseReports: AbuseReport,
};
