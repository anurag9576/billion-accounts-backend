function notFoundHandler(req, res) {
  res.status(404).json({
    error: 'NOT_FOUND',
    message: `Route ${req.method} ${req.originalUrl} not found`,
  });
}

function errorHandler(err, req, res, _next) {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'INVALID_JSON',
      message: 'Malformed JSON request body',
    });
  }

  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({
      error: 'PAYLOAD_TOO_LARGE',
      message: 'Request body exceeds allowed size limit',
    });
  }

  if (err && err.statusCode === 409) {
    return res.status(409).json({
      error: err.code || 'ACCOUNT_CONFLICT',
      message: err.message,
      field: err.field,
      conflicts: err.conflicts || (err.field ? [err.field] : []),
    });
  }

  if (err && (err.code === 11000 || err.code === 11001)) {
    return res.status(409).json({
      error: 'ACCOUNT_CONFLICT',
      message: 'Username or email is already taken',
    });
  }

  if (err && err.name === 'ValidationError') {
    const firstKey = Object.keys(err.errors || {})[0];
    const message = firstKey ? err.errors[firstKey].message : err.message;
    return res.status(400).json({
      error: 'VALIDATION_ERROR',
      field: firstKey || undefined,
      message,
    });
  }

  if (err && (err.code === 50 || err.name === 'MongooseServerSelectionError')) {
    return res.status(503).json({
      error: 'DATABASE_UNAVAILABLE',
      message: 'Database request timed out or database is unavailable',
    });
  }

  console.error('[Server Error]', err);
  const statusCode = err && Number.isInteger(err.statusCode) ? err.statusCode : 500;
  return res.status(statusCode).json({
    error: 'INTERNAL_SERVER_ERROR',
    message:
      process.env.NODE_ENV === 'production'
        ? 'An unexpected error occurred'
        : err.message || 'An unexpected error occurred',
  });
}

module.exports = {
  notFoundHandler,
  errorHandler,
};
