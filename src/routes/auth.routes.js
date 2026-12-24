const express = require('express');
const authController = require('../controllers/auth.controller');
const {
  validateAvailabilityInput,
  validateSignupInput,
} = require('../middleware/validate.middleware');
const { createRateLimiter } = require('../middleware/rateLimit.middleware');

function createAuthRouter({
  controller = authController,
  rateLimiter = createRateLimiter(),
} = {}) {
  const router = express.Router();

  router.get('/check', rateLimiter, validateAvailabilityInput, controller.checkAvailability);
  router.post('/check', rateLimiter, validateAvailabilityInput, controller.checkAvailability);
  router.get('/check-availability', rateLimiter, validateAvailabilityInput, controller.checkAvailability);
  router.post('/check-availability', rateLimiter, validateAvailabilityInput, controller.checkAvailability);

  router.post('/signup', rateLimiter, validateSignupInput, controller.signup);
  router.post('/register', rateLimiter, validateSignupInput, controller.signup);

  router.get('/stats', controller.getStats);

  return router;
}

const router = createAuthRouter();
router.createAuthRouter = createAuthRouter;

module.exports = router;
