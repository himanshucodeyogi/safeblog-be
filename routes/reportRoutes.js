const express = require('express');
const router = express.Router();
const { authenticateToken } = require('../middleware/auth');
const reportController = require('../controllers/reportController');

// Report abuse / objectionable content (Google Play UGC policy).
router.post('/', authenticateToken, reportController.createReport);

module.exports = router;
