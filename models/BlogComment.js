const mongoose = require('mongoose');

const BlogCommentSchema = new mongoose.Schema(
  {
    blogId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'DecoyBlog',
      required: [true, 'Blog reference is required'],
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: [true, 'Comment author is required'],
      index: true,
    },
    content: {
      type: String,
      required: [true, 'Comment cannot be empty'],
      trim: true,
      maxlength: [2000, 'Comment cannot exceed 2,000 characters'],
    },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  }
);

BlogCommentSchema.index({ blogId: 1, createdAt: 1 });

module.exports =
  mongoose.models.BlogComment || mongoose.model('BlogComment', BlogCommentSchema);
