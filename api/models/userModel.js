const mongoose = require('mongoose');
const Schema = mongoose.Schema;
const bcrypt = require('bcrypt');

const macroProfileSchema = new Schema({
  form: {
    units: String,
    gender: String,
    age: String,
    weight: String,
    heightCm: String,
    heightFt: String,
    heightIn: String,
    activity: String,
    goal: String,
    followsKeto: Boolean
  },
  age: Number,
  weightKg: Number,
  heightCm: Number,
  calories: Number,
  protein: Number,
  carbs: Number,
  fat: Number,
  mealCalories: Number,
  mealProtein: Number,
  mealCarbs: Number,
  mealFat: Number,
  homeCalories: Number,
  carbTypeSlug: String,
  carbTypeName: String,
  savedAt: Date
}, { _id: false });

const userSchema = new Schema({
  role: {
    type: String,
    enum: ['user', 'admin'],
    default: 'user'
  },
  firstName: {
    type: String,
    required: 'Kindly enter your first name'
  },
  lastName: {
    type: String,
    required: 'Kindly enter your last name'
  },
  email: {
    type: String,
    required: 'Kindly enter your email',
    unique: true
  },
  password: {
    type: String,
    required: 'Kindly enter your password'
  },
  confirmPassword: {
    type: String,
    required: 'Kindly confirm your password'
  },
  // Token to reset password
  resetLink: {
    data: String,
    default: ''
  },
  mobile: {
    type: String,
    required: 'Kindly enter mobile number'
  },
  postalAddress: {
    type: String,
    required: 'Kindly enter your postal address'
  },
  mapsUrl: {
    type: String,
    default: ''
  },
  profileImageUrl: {
    type: String
  },
  age: {
    type: Number
  },
  gender: {
    type: String,
    enum: ['', 'male', 'female', 'other'],
    default: ''
  },
  genderOther: {
    type: String,
    default: ''
  },
  profession: {
    type: String,
    default: ''
  },
  professionOther: {
    type: String,
    default: ''
  },
  macroProfile: {
    type: macroProfileSchema,
    default: undefined
  },
  referralCode: {
    type: String,
    unique: true,
    sparse: true,
    uppercase: true,
    trim: true
  },
  notificationPrefs: {
    announcements: {
      type: Boolean,
      default: true
    }
  },
  created_date: {
    type: Date,
    default: Date.now
  },
  resetPasswordToken: {
    type: String,
    default: ''
  },
  resetPasswordExpires: {
    type: Date,
    default: ''
  }
}, {
  timestamps: true
});

// hash the password
userSchema.pre('save', async function(next) {
  if (this.isModified('password')) {
    try {
      const salt = await bcrypt.genSalt(10);
      this.password = await bcrypt.hash(this.password, salt);
      next();
    } catch (err) {
      return next(err);
    }
  } else {
    next();
  }
});

userSchema.methods.comparePassword = function(password, next) {
  let user = this;
  return bcrypt.compareSync(password, user.password);
};

module.exports = mongoose.model('Users', userSchema);
