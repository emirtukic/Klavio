const router = require('express').Router();
const auth = require('../middleware/auth');
const role = require('../middleware/roleCheck');
const c = require('../controllers/outreachController');

const sa = [auth, role('super_admin')];

router.get('/leads',           ...sa, c.getAll);
router.get('/template',        ...sa, c.getTemplate);
router.post('/leads',          ...sa, c.create);
router.patch('/leads/:id',     ...sa, c.update);
router.delete('/leads/:id',    ...sa, c.remove);
router.post('/leads/:id/send', ...sa, c.sendOutreach);
router.post('/webhook', c.brevoWebhook);

module.exports = router;
