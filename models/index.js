const User = require('./User');
const DecoyBlog = require('./DecoyBlog');
const BlogComment = require('./BlogComment');
const BlogNotification = require('./BlogNotification');
const PrivateChat = require('./PrivateChat');
const Message = require('./Message');
const Status = require('./Status');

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
};
