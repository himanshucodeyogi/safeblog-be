/**
 * Message templates / quick replies.
 *
 *   GET    /api/chat/templates
 *   POST   /api/chat/templates
 *   PATCH  /api/chat/templates/:id
 *   DELETE /api/chat/templates/:id
 */
const { MessageTemplate } = require('../models');

function serializeTemplate(t) {
  return {
    id: t._id,
    title: t.title,
    body: t.body,
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}

/** GET /api/chat/templates */
exports.listTemplates = async (req, res) => {
  try {
    const templates = await MessageTemplate.find({ userId: req.user.userId })
      .sort({ updatedAt: -1 })
      .limit(200);
    res.status(200).json({
      success: true,
      count: templates.length,
      templates: templates.map(serializeTemplate),
    });
  } catch (error) {
    console.error('[TemplateController.listTemplates] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** POST /api/chat/templates */
exports.createTemplate = async (req, res) => {
  try {
    const title = String(req.body?.title || '').trim();
    const body = String(req.body?.body || '').trim();
    if (!title) return res.status(400).json({ error: 'title is required' });
    if (!body) return res.status(400).json({ error: 'body is required' });
    if (title.length > 80) {
      return res.status(400).json({ error: 'title cannot exceed 80 characters' });
    }
    if (body.length > 2000) {
      return res.status(400).json({ error: 'body cannot exceed 2000 characters' });
    }

    const template = await MessageTemplate.create({
      userId: req.user.userId,
      title,
      body,
    });
    res.status(201).json({ success: true, template: serializeTemplate(template) });
  } catch (error) {
    console.error('[TemplateController.createTemplate] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** PATCH /api/chat/templates/:id */
exports.updateTemplate = async (req, res) => {
  try {
    const template = await MessageTemplate.findOne({
      _id: req.params.id,
      userId: req.user.userId,
    });
    if (!template) return res.status(404).json({ error: 'Template not found' });

    if (req.body?.title !== undefined) {
      const title = String(req.body.title).trim();
      if (!title) return res.status(400).json({ error: 'title cannot be empty' });
      if (title.length > 80) {
        return res.status(400).json({ error: 'title cannot exceed 80 characters' });
      }
      template.title = title;
    }
    if (req.body?.body !== undefined) {
      const body = String(req.body.body).trim();
      if (!body) return res.status(400).json({ error: 'body cannot be empty' });
      if (body.length > 2000) {
        return res.status(400).json({ error: 'body cannot exceed 2000 characters' });
      }
      template.body = body;
    }

    await template.save();
    res.status(200).json({ success: true, template: serializeTemplate(template) });
  } catch (error) {
    console.error('[TemplateController.updateTemplate] Error:', error);
    res.status(500).json({ error: error.message });
  }
};

/** DELETE /api/chat/templates/:id */
exports.deleteTemplate = async (req, res) => {
  try {
    const deleted = await MessageTemplate.findOneAndDelete({
      _id: req.params.id,
      userId: req.user.userId,
    });
    if (!deleted) return res.status(404).json({ error: 'Template not found' });
    res.status(200).json({ success: true, message: 'Template deleted' });
  } catch (error) {
    console.error('[TemplateController.deleteTemplate] Error:', error);
    res.status(500).json({ error: error.message });
  }
};