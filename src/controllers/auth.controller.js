const accountService = require('../services/account.service');

function createAuthController(service = accountService) {
  async function checkAvailability(req, res, next) {
    try {
      const result = await service.checkAvailability(req.validatedInput);
      return res.status(200).json(result);
    } catch (err) {
      return next(err);
    }
  }

  async function signup(req, res, next) {
    try {
      const result = await service.createAccount(req.validatedInput);
      return res.status(201).json({
        message: 'Account created successfully',
        user: result.user,
        tookMs: result.tookMs,
      });
    } catch (err) {
      return next(err);
    }
  }

  async function getStats(req, res, next) {
    try {
      const stats = await service.getAccountStats();
      return res.status(200).json(stats);
    } catch (err) {
      return next(err);
    }
  }

  return {
    checkAvailability,
    signup,
    getStats,
  };
}

const defaultController = createAuthController();

module.exports = {
  ...defaultController,
  createAuthController,
};
