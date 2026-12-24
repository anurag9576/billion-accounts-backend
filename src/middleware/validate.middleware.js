const USERNAME_PATTERN = /^[a-zA-Z0-9_.-]{3,30}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function validationError(res, field, message) {
  return res.status(400).json({
    error: 'VALIDATION_ERROR',
    field,
    message,
  });
}

function validateUsernameFormat(username) {
  if (typeof username !== 'string') {
    return 'Username must be a string';
  }
  const trimmed = username.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    return 'Username must be 3-30 characters and contain only letters, numbers, "_", ".", or "-"';
  }
  return null;
}

function validateEmailFormat(email) {
  if (typeof email !== 'string') {
    return 'Email must be a string';
  }
  const trimmed = email.trim();
  if (trimmed.length === 0 || trimmed.length > 254 || !EMAIL_PATTERN.test(trimmed)) {
    return 'Please provide a valid email address (max 254 characters)';
  }
  return null;
}

function validatePasswordFormat(password) {
  if (typeof password !== 'string') {
    return 'Password must be a string';
  }
  if (password.length < 8 || password.length > 128) {
    return 'Password must be between 8 and 128 characters';
  }
  return null;
}

function validateAvailabilityInput(req, res, next) {
  const source = req.method === 'GET' ? req.query : req.body || {};
  const hasUsername = source.username !== undefined && String(source.username).trim() !== '';
  const hasEmail = source.email !== undefined && String(source.email).trim() !== '';

  if (!hasUsername && !hasEmail) {
    return validationError(
      res,
      'username',
      'Provide at least one of "username" or "email" to check availability'
    );
  }

  const validated = {};

  if (hasUsername) {
    const err = validateUsernameFormat(source.username);
    if (err) {
      return validationError(res, 'username', err);
    }
    validated.username = source.username.trim();
  }

  if (hasEmail) {
    const err = validateEmailFormat(source.email);
    if (err) {
      return validationError(res, 'email', err);
    }
    validated.email = source.email.trim().toLowerCase();
  }

  req.validatedInput = validated;
  return next();
}

function validateSignupInput(req, res, next) {
  const body = req.body || {};

  const usernameErr = validateUsernameFormat(body.username);
  if (usernameErr) {
    return validationError(res, 'username', usernameErr);
  }

  const emailErr = validateEmailFormat(body.email);
  if (emailErr) {
    return validationError(res, 'email', emailErr);
  }

  const passwordErr = validatePasswordFormat(body.password);
  if (passwordErr) {
    return validationError(res, 'password', passwordErr);
  }

  req.validatedInput = {
    username: body.username.trim(),
    email: body.email.trim().toLowerCase(),
    password: body.password,
  };

  return next();
}

module.exports = {
  validateAvailabilityInput,
  validateSignupInput,
};
