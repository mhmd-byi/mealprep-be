const moment = require('moment');
const User = require('../models/userModel');
const Subscription = require('../models/subscriptionModel');
const MealCancellation = require('../models/mealcancellation');
const jwt = require('jsonwebtoken');
const Token = require('../models/token');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { MailtrapClient } = require('mailtrap');
const confirmMobileOtp = require('../models/confirmMobileOtp');
const { sendWhatsAppMessage } = require('../utils/sendWhatsApp');
const { TEST_CUSTOMER_EMAILS } = require('../utils/excludedAccounts');
const {
  PROFILE_FIELD_KEYS,
  pickProfileFields,
  pickSubmittedProfileFields,
  cleanProfileFields
} = require('../utils/profileFields');
const { cleanMapsUrl } = require('../utils/mapsUrl');
const { cleanMacroProfile } = require('../utils/macroProfile');
const { requireAuth } = require('../utils/requireAuth');
const { requireAdmin } = require('../utils/requireAdmin');
const { logAccountCreated } = require('../utils/accountActivity');
const { deleteCustomerData } = require('../utils/deleteCustomerData');
const SubscriptionAuditLog = require('../models/subscriptionAuditLogModel');
const { walletBalance } = require('../utils/wallet');
const { createRateLimiter, clientIp } = require('../utils/rateLimiter');
const { getReferralSettings, findReferrerByCode, attachReferral, normalizeCode, canUseCode } = require('../utils/referrals');
const TrainerProfile = require('../models/trainerProfileModel');
require('dotenv').config();

const HIDDEN_USER_FIELDS = '-password -confirmPassword -resetPasswordToken -resetPasswordExpires -resetLink';
const HIDDEN_USER_PROJECTION = {
  password: 0,
  confirmPassword: 0,
  resetPasswordToken: 0,
  resetPasswordExpires: 0,
  resetLink: 0
};

const SELF_EDITABLE_FIELDS = [
  'firstName',
  'lastName',
  'postalAddress',
  'mapsUrl',
  'password',
  'profileImageUrl',
  'age',
  ...PROFILE_FIELD_KEYS
];
const ADMIN_EDITABLE_FIELDS = [...SELF_EDITABLE_FIELDS, 'email', 'mobile'];

const canAccessUser = (caller, userId) => caller.role === 'admin' || caller._id.toString() === String(userId);

const generateToken = (userId, expires, type) => {
  const payload = {
    sub: userId,
    iat: moment().unix(),
    exp: expires.unix(),
    type
  };
  return jwt.sign(payload, process.env.JWT_SECRET);
};

const saveToken = async (token, userId, expires, type, blacklisted = false) => {
  const tokenDoc = await Token.create({
    token,
    user: userId,
    expires: expires.toDate(),
    type,
    blacklisted
  });
  return tokenDoc;
};

const MOBILE_SESSION_DAYS = 60;
const WEB_SESSION_MAX_SECONDS = 2 * 24 * 60 * 60;
const ADMIN_APP_BLOCKED_MESSAGE =
  "Admin accounts can't sign in on the Mealprep app. Please use the admin portal at app.mealprep.co.in.";

const isMobileClient = (req) => req.body?.clientType === 'mobile';
const isMobileSessionToken = (decoded) => decoded.exp - decoded.iat > WEB_SESSION_MAX_SECONDS;
const blockAdminOnApp = (res) => res.status(403).json({ message: ADMIN_APP_BLOCKED_MESSAGE, code: 'ADMIN_APP_BLOCKED' });

const generateAuthTokens = async (user, { longSession = false } = {}) => {
  const accessTokenExpires = moment().add(12, 'hours');
  const accessToken = generateToken(user.id, accessTokenExpires, 'access');

  const refreshTokenExpires = moment().add(longSession ? MOBILE_SESSION_DAYS : 1, 'days');
  const refreshToken = generateToken(user.id, refreshTokenExpires, 'refresh');
  await saveToken(refreshToken, user.id, refreshTokenExpires, 'refresh');

  return {
    access: {
      token: accessToken,
      expires: accessTokenExpires.toDate()
    },
    refresh: {
      token: refreshToken,
      expires: refreshTokenExpires.toDate()
    }
  };
};

class ApiError extends Error {
  constructor(message, statusCode) {
    super(message);
    this.statusCode = statusCode;
    this.isOperational = true;
    Error.captureStackTrace(this, this.constructor);
  }
}

const availabilityLimiter = createRateLimiter({ max: 120, windowMs: 10 * 60 * 1000 });

const checkAvailability = async (req, res) => {
  try {
    if (!availabilityLimiter.allow(clientIp(req))) {
      return res.status(429).json({ message: 'Too many checks. Please try again in a few minutes.' });
    }
    const email = typeof req.body?.email === 'string' ? req.body.email.trim() : '';
    const mobile = typeof req.body?.mobile === 'string' ? req.body.mobile.trim() : '';
    const [emailUser, mobileUser] = await Promise.all([
      email ? User.findOne({ email }).collation({ locale: 'en', strength: 2 }).select('_id').lean() : null,
      mobile ? User.findOne({ mobile }).select('_id').lean() : null
    ]);
    res.json({ emailTaken: Boolean(emailUser), mobileTaken: Boolean(mobileUser) });
  } catch (error) {
    console.error('Error checking availability:', error);
    res.status(500).json({ message: 'Internal Server Error' });
  }
};

// Create a new User API
const createUser = async function (req, res) {
  try {
    const emails = await User.find({ email: req.body.email });
    const mobiles = await User.find({ mobile: req.body.mobile });
    if (emails.length > 0) {
      throw new ApiError('Email already taken', 400);
    }
    if (mobiles.length > 0) {
      throw new ApiError('Phone number already taken', 400);
    }
    const profile = await cleanProfileFields(req.body);
    if (profile.error) {
      throw new ApiError(profile.error, 400);
    }
    const maps = cleanMapsUrl(req.body.mapsUrl);
    if (maps.error) {
      throw new ApiError(maps.error, 400);
    }
    const signupFields = { ...req.body };
    ['referralCode', 'macroProfile', 'role', 'resetPasswordToken', 'resetPasswordExpires', 'resetLink'].forEach((field) => delete signupFields[field]);
    const referralCode = normalizeCode(req.body.referralCode);
    let useReferral = false;
    if (referralCode) {
      const referralSettings = await getReferralSettings();
      const referrer = await findReferrerByCode(referralCode);
      if (await canUseCode(referrer, referralSettings)) {
        useReferral = true;
      } else if (referralSettings.enabled) {
        throw new ApiError("That referral code isn't valid. Check it, or leave it empty.", 400);
      }
    }
    const newUser = new User({
      ...signupFields,
      ...profile.value,
      mapsUrl: maps.value,
      role: 'user'
    });
    newUser.save(async function (err, user) {
      if (err) {
        throw new ApiError('Database error on user creation', 500);
      }
      const tokens = await generateAuthTokens(user, { longSession: isMobileClient(req) });
      const userData = { user, tokens };
      await logAccountCreated(user._id);
      if (useReferral) {
        attachReferral({ referee: user, code: referralCode }).catch((referralError) =>
          console.error('Could not attach the referral code:', referralError.message)
        );
      }
      sendWhatsAppMessage({
        campaignEnvVar: 'AISENSY_WELCOME_CAMPAIGN',
        mobileNumber: user.mobile,
        customerName: user.firstName,
        templateParams: [user.firstName]
      }).catch((notifyError) => console.error('Welcome WhatsApp send failed:', notifyError.message));
      res.json(userData);
    });
  } catch (e) {
    res.status(e.statusCode || 500).send({ message: e.message });
  }
};

const validateUserCredentials = async (email, password) => {
  try {
    const user = await User.findOne({ email });
    if (!user) {
      return null;
    }
    const isMatch = await bcrypt.compare(password, user.password);
    return isMatch ? user : null;
  } catch (err) {
    console.error('Error during authentication:', err);
    throw new Error('Authentication failed');
  }
};

// Login User API
const getUserByEmailAndPassword = async (req, res) => {
  const { email, password } = req.body;

  try {
    const user = await validateUserCredentials(email, password);

    if (user && user.role === 'admin' && isMobileClient(req)) {
      return blockAdminOnApp(res);
    }
    if (user) {
      const tokens = await generateAuthTokens(user, { longSession: isMobileClient(req) });
      res.json({
        message: 'Login successful',
        tokens,
        userId: user.id,
        role: user.role,
        firstName: user.firstName,
        lastName: user.lastName
      });
    } else {
      res.status(401).json({ message: 'Invalid email or password' });
    }
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

const getUserByMobileNumberAndOtp = async (req, res) => {
  const { mobile, otp } = req.body;
  const user = await User.findOne({ mobile });
  if (!user) {
    return res.status(401).json({ message: 'User not found' });
  }
  const verifyOtp = await confirmMobileOtp.findOne({ mobileNumber: mobile, otp: otp });
  if (!verifyOtp) {
    return res.status(401).json({ message: 'Invalid OTP' });
  }
  if (user.role === 'admin' && isMobileClient(req)) {
    return blockAdminOnApp(res);
  }
  const tokens = await generateAuthTokens(user, { longSession: isMobileClient(req) });
  res.json({
    message: 'Login successful',
    tokens,
    userId: user.id,
    role: user.role,
    email: user.email,
    firstName: user.firstName,
    lastName: user.lastName
  });
};

// Get All Users API
const getAllUsers = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    // Real customer accounts only — matches getAllUsersWithMealCounts, so an
    // admin's own login (or the known test customer account) never counts as
    // a "registered user" anywhere this is used (Dashboard's total count,
    // User Meal Tracking's search list, the admin customer-search modals, etc).
    const response = await User.find({ role: 'user', email: { $nin: TEST_CUSTOMER_EMAILS } }).select(HIDDEN_USER_FIELDS);
    res.status(200).json({
      users: response
    });
  } catch (e) {
    res.status(401).json({ message: 'Error fetching users' });
  }
};

const getAllUsersWithMealCounts = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { plan, activeOnly } = req.query;

    const pipeline = [
      { $match: { role: 'user', email: { $nin: TEST_CUSTOMER_EMAILS } } },
      { $sort: { createdAt: -1, _id: -1 } },
      { $project: HIDDEN_USER_PROJECTION },
      // Join Subscriptions
      {
        $lookup: {
          from: 'subscriptions',
          localField: '_id',
          foreignField: 'userId',
          as: 'subscriptions'
        }
      },
      // Join MealCancellations
      {
        $lookup: {
          from: 'mealcancellations',
          localField: '_id',
          foreignField: 'userId',
          as: 'cancellations'
        }
      },
      // Calculate active meal counts and total meals in aggregation
      {
        $addFields: {
          mealCounts: {
            $reduce: {
              input: {
                $filter: {
                  input: '$subscriptions',
                  as: 'sub',
                  cond: { $eq: ['$$sub.status', 'active'] }
                }
              },
              initialValue: { lunchMeals: 0, dinnerMeals: 0, nextDayLunchMeals: 0, nextDayDinnerMeals: 0 },
              in: {
                lunchMeals: { $add: ['$$value.lunchMeals', { $ifNull: ['$$this.lunchMeals', 0] }] },
                dinnerMeals: { $add: ['$$value.dinnerMeals', { $ifNull: ['$$this.dinnerMeals', 0] }] },
                nextDayLunchMeals: { $add: ['$$value.nextDayLunchMeals', { $ifNull: ['$$this.nextDayLunchMeals', 0] }] },
                nextDayDinnerMeals: { $add: ['$$value.nextDayDinnerMeals', { $ifNull: ['$$this.nextDayDinnerMeals', 0] }] }
              }
            }
          }
        }
      },
      {
        $addFields: {
          totalActiveMeals: {
            $add: [
              '$mealCounts.lunchMeals',
              '$mealCounts.dinnerMeals',
              '$mealCounts.nextDayLunchMeals',
              '$mealCounts.nextDayDinnerMeals'
            ]
          }
        }
      }
    ];

    // Filter by Active Only if requested
    if (activeOnly === 'true') {
      pipeline.push({ $match: { totalActiveMeals: { $gt: 0 } } });
    }

    // Filter by Plan if requested
    if (plan) {
      pipeline.push({
        $match: {
          subscriptions: {
            $elemMatch: {
              status: 'active',
              plan: { $regex: String(plan).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' }
            }
          },
          totalActiveMeals: { $gt: 0 }
        }
      });
    }

    const result = await User.aggregate(pipeline);
    res.json(result);
  } catch (e) {
    console.error('Error fetching users with meal counts:', e);
    res.status(500).json({ message: 'Internal Server Error', error: e.message });
  }
};

// Get User By ID API
const getUserById = async (req, res) => {
  try {
    const caller = await requireAuth(req, res);
    if (!caller) return;
    if (!canAccessUser(caller, req.params.userId)) {
      return res.status(403).send({ message: 'You can only view your own account.' });
    }

    const user = await User.findById(req.params.userId).select(HIDDEN_USER_FIELDS).lean();
    if (!user) {
      return res.status(404).send({ message: 'User not found with id ' + req.params.userId });
    }

    const subscriptions = await Subscription.find({ userId: user._id }).sort({ createdAt: 1, _id: 1 }).exec();
    // Only sum meal counts from the active subscription
    const activeSubscriptions = subscriptions.filter(s => s.status === 'active');
    const mealCounts = activeSubscriptions.reduce((acc, curr) => {
      acc.lunchMeals += curr.lunchMeals;
      acc.dinnerMeals += curr.dinnerMeals;
      acc.nextDayLunchMeals += curr.nextDayLunchMeals;
      acc.nextDayDinnerMeals += curr.nextDayDinnerMeals;
      return acc;
    }, { lunchMeals: 0, dinnerMeals: 0, nextDayLunchMeals: 0, nextDayDinnerMeals: 0 });

    const cancellations = await MealCancellation.find({ userId: user._id }).sort({ startDate: 1 }).lean();
    const isTrainer = user.role === 'user' && Boolean(await TrainerProfile.exists({ userId: user._id, active: true }));

    res.json({
      ...user,
      isTrainer,
      mealCounts,
      subscriptions,
      cancellations,
    });
  } catch (err) {
    console.error('Error fetching user by ID:', err);
    res.status(500).send(err);
  }
};

// Update User API
const updateUser = async function (req, res) {
  const caller = await requireAuth(req, res);
  if (!caller) return;
  if (!canAccessUser(caller, req.params.userId)) {
    return res.status(403).send({ message: 'You can only edit your own account.' });
  }

  const editableFields = caller.role === 'admin' ? ADMIN_EDITABLE_FIELDS : SELF_EDITABLE_FIELDS;
  let updateData = Object.fromEntries(Object.entries(req.body).filter(([key]) => editableFields.includes(key)));

  if (updateData.password) {
    const salt = await bcrypt.genSalt(10);
    updateData.password = await bcrypt.hash(updateData.password, salt);
  }

  updateData = Object.fromEntries(Object.entries(updateData).filter(([_, v]) => v != null && v !== ''));

  if ('mapsUrl' in req.body) {
    const maps = cleanMapsUrl(req.body.mapsUrl);
    if (maps.error) {
      return res.status(400).send({ message: maps.error });
    }
    updateData.mapsUrl = maps.value;
  }

  try {
    if (PROFILE_FIELD_KEYS.some((key) => key in req.body)) {
      const existing = await User.findById(req.params.userId).lean();
      if (!existing) {
        return res.status(404).send({ message: 'User not found with id ' + req.params.userId });
      }
      const profile = await cleanProfileFields(
        { ...pickProfileFields(existing), ...pickSubmittedProfileFields(req.body) },
        existing
      );
      if (profile.error) {
        return res.status(400).send({ message: profile.error });
      }
      Object.assign(updateData, profile.value);
    }

    const updatedUser = await User.findOneAndUpdate({ _id: req.params.userId }, updateData, { new: true })
      .select(HIDDEN_USER_FIELDS);

    if (!updatedUser) {
      return res.status(404).send({ message: 'User not found with id ' + req.params.userId });
    }
    res.json(updatedUser);
  } catch (err) {
    res.status(500).send(err);
  }
};

const saveMacroProfile = async (req, res) => {
  try {
    const caller = await requireAuth(req, res);
    if (!caller) return;
    const targetId = String(req.params.userId || '');
    if (!/^[a-f0-9]{24}$/i.test(targetId)) {
      return res.status(404).json({ message: 'Account not found.' });
    }
    if (!canAccessUser(caller, targetId)) {
      return res.status(403).json({ message: 'You can only save your own macro targets.' });
    }
    const cleaned = cleanMacroProfile(req.body);
    if (cleaned.error) {
      return res.status(400).json({ message: cleaned.error });
    }
    const user = await User.findByIdAndUpdate(targetId, { $set: { macroProfile: cleaned.value } }, { new: true })
      .select('macroProfile')
      .lean();
    if (!user) {
      return res.status(404).json({ message: 'Account not found.' });
    }
    res.json({ macroProfile: user.macroProfile });
  } catch (error) {
    console.error('Error saving macro profile:', error);
    res.status(500).json({ message: 'Could not save your macro targets. Please try again.' });
  }
};

const deleteUser = async function (req, res) {
  const caller = await requireAuth(req, res);
  if (!caller) return;
  const targetId = String(req.params.userId || '');
  if (!/^[a-f0-9]{24}$/i.test(targetId)) {
    return res.status(404).json({ message: 'Account not found.' });
  }
  if (!canAccessUser(caller, targetId)) {
    return res.status(403).json({ message: 'You can only delete your own account.' });
  }

  try {
    const target = await User.findById(targetId);
    if (!target) {
      return res.status(404).json({ message: 'Account not found.' });
    }
    if (target.role !== 'user') {
      return res.status(403).json({ message: 'Only customer accounts can be deleted.' });
    }

    const deletedByAdmin = !caller._id.equals(target._id);
    const adminReason = req.body && typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
    if (deletedByAdmin && !adminReason) {
      return res.status(400).json({ message: 'Add a reason for deleting this account.' });
    }
    const [openSubs, balance] = await Promise.all([
      Subscription.find(
        { userId: target._id, status: { $in: ['active', 'queued'] } },
        'plan status lunchMeals dinnerMeals nextDayLunchMeals nextDayDinnerMeals'
      ).lean(),
      walletBalance(target._id)
    ]);
    const mealsLeft = openSubs.reduce(
      (sum, sub) => sum + (sub.lunchMeals || 0) + (sub.dinnerMeals || 0) + (sub.nextDayLunchMeals || 0) + (sub.nextDayDinnerMeals || 0),
      0
    );
    const deletedBy = deletedByAdmin
      ? {
          actor: 'admin',
          adminId: caller._id,
          adminName: `${caller.firstName || ''} ${caller.lastName || ''}`.trim() || caller.email || 'Admin',
          adminEmail: caller.email || 'unknown'
        }
      : { actor: 'customer' };
    const auditLog = await SubscriptionAuditLog.create({
      ...deletedBy,
      userId: target._id,
      customerName: `${target.firstName || ''} ${target.lastName || ''}`.trim(),
      customerEmail: target.email || '',
      customerMobile: target.mobile || '',
      action: 'delete_account',
      reason: deletedByAdmin ? adminReason : 'The customer deleted their own account.',
      before: { mealsLeft, walletBalance: balance, openPlans: openSubs.map((sub) => `${sub.plan} (${sub.status})`) },
      after: null
    });

    const removed = await deleteCustomerData(target);
    await SubscriptionAuditLog.updateOne({ _id: auditLog._id }, { $set: { after: { removed } } });
    console.log(`Account ${target._id} deleted by ${deletedByAdmin ? `admin ${caller._id}` : 'the customer'}:`, JSON.stringify(removed));
    res.json({ message: 'Account deleted.', removed });
  } catch (error) {
    console.error('Error deleting account:', error);
    res.status(500).json({ message: 'Could not delete the account. Please try again.' });
  }
};

// Forgot and Reset Password API
const forgotPassword = async function (req, res) {
  const user = await User.findOne({ email: req.body.email });
  if (!user) {
    return res.status(200).json({ message: 'If the email exists, a reset link has been sent.' });
  }
  // Generate token and hash it
  const token = crypto.randomBytes(20).toString('hex');
  const hashedToken = crypto.createHash('sha256').update(token).digest('hex');

  user.resetPasswordToken = hashedToken;
  user.resetPasswordExpires = Date.now() + 3600000; // 1 hour
  await user.save();

  // Send email via Mailtrap
  const resetUrl = `https://app.mealprep.co.in/reset-password/${token}`;
  const client = new MailtrapClient({ token: process.env.MAILTRAP_API_TOKEN });
  const sender = {
    email: "hello@app.mealprep.co.in",
    name: "Mealprep",
  };

  client
    .send({
      from: sender,
      to: [{ email: user.email }],
      subject: 'Password Reset Request',
      html: `Click <a href="${resetUrl}">here</a> to reset your password. Link expires in 1 hour.`,
    })
  res.status(200).json({ message: 'Password reset email sent.' });
};

// Logout API
const logout = async (req, res) => {
  try {
    const { refreshToken } = req.body;


    if (!refreshToken) {
      return res.status(400).json({ message: 'Refresh token is required' });
    }
    const updatedToken = await Token.findOneAndUpdate({ token: refreshToken }, { blacklisted: true }, { new: true });

    if (!updatedToken) {
      return res.status(404).json({ message: 'Refresh token not found' });
    }

    res.json({ message: 'Logout successful' });
  } catch (error) {
    console.error('Logout error:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

const refreshAccessToken = async (req, res) => {
  try {
    const { refreshToken } = req.body;
    if (!refreshToken) {
      return res.status(400).json({ message: 'Refresh token is required' });
    }

    let decoded;
    try {
      decoded = jwt.verify(refreshToken, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }
    if (decoded.type !== 'refresh') {
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }

    const stored = await Token.findOne({ token: refreshToken, type: 'refresh', blacklisted: false });
    if (!stored || stored.expires < new Date()) {
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }

    const user = await User.findById(decoded.sub);
    if (!user) {
      return res.status(401).json({ message: 'Invalid or expired refresh token' });
    }
    if (user.role === 'admin' && isMobileSessionToken(decoded)) {
      await Token.updateOne({ _id: stored._id }, { blacklisted: true });
      return res.status(401).json({ message: ADMIN_APP_BLOCKED_MESSAGE, code: 'ADMIN_APP_BLOCKED' });
    }

    const accessTokenExpires = moment().add(12, 'hours');
    res.json({
      access: {
        token: generateToken(user.id, accessTokenExpires, 'access'),
        expires: accessTokenExpires.toDate()
      }
    });
  } catch (error) {
    console.error('Refresh token error:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

const resetPassword = async (req, res) => {
  const { token } = req.params;
  const { password } = req.body;

  const hashedToken = crypto.createHash('sha256').update(token).digest('hex');
  const user = await User.findOne({
    resetPasswordToken: hashedToken,
    resetPasswordExpires: { $gt: Date.now() },
  });

  if (!user) {
    return res.status(400).json({ message: 'Invalid or expired token.' });
  }

  // Update password and clear reset fields
  user.password = password;
  user.confirmPassword = password;
  user.resetPasswordToken = undefined;
  user.resetPasswordExpires = undefined;
  await user.save();

  res.status(200).json({ message: 'Password updated successfully.' });
};

const getUserByMobileNumber = async (mobile) => {
  const user = await User.findOne({ mobile });
  return user ? user.firstName : null;
}


module.exports = {
  checkAvailability,
  createUser,
  getAllUsers,
  getUserById,
  saveMacroProfile,
  updateUser,
  deleteUser,
  forgotPassword,
  getUserByEmailAndPassword,
  logout,
  refreshAccessToken,
  getAllUsersWithMealCounts,
  resetPassword,
  getUserByMobileNumberAndOtp,
  getUserByMobileNumber,
};
