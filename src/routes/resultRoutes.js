const express = require('express');
const studentController = require('../controllers/studentController');
const { authenticateToken } = require('../middleware/auth');
const router = express.Router();
router.use(authenticateToken);
router.get('/', studentController.getResults);
router.get('/:resultId', studentController.getResultDetails);
module.exports = router;
