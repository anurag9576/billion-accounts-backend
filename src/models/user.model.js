const mongoose = require('mongoose');


const userSchema = new mongoose.Schema(
  {
    username: {
      type: String,
      required: [true, 'Username is required'],
      trim: true,
      minlength: [3, 'Username must be at least 3 characters'],
      maxlength: [30, 'Username must be at most 30 characters'],
    },
    usernameNormalized: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: 30,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      maxlength: [254, 'Email must be at most 254 characters'],
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
    },
  },
  {
    collection: 'accounts',
    timestamps: true,
    versionKey: false,
    autoIndex: true,
  }
);

userSchema.pre('validate', function normalizeIdentityFields() {
  if (typeof this.username === 'string') {
    this.username = this.username.trim();
    this.usernameNormalized = this.username.toLowerCase();
  }
  if (typeof this.email === 'string') {
    this.email = this.email.trim().toLowerCase();
  }
});

const User = mongoose.models.User || mongoose.model('User', userSchema);

module.exports = User;
