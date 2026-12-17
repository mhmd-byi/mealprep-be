const Activity = require('../models/activityModel');
const { todayCalendarDateUTC } = require('./dateUtils');

const logAccountCreated = async (userId) => {
  try {
    await Activity.create({
      userId,
      date: todayCalendarDateUTC(),
      description: 'Account created',
      category: 'account'
    });
  } catch (error) {
    console.error('Error logging account activity:', error.message);
  }
};

module.exports = { logAccountCreated };
