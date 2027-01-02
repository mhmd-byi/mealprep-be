const Notification = require('../models/notificationModel');
const { deliverItems, clip, BODY_MAX } = require('./notificationSender');

const TITLE_MAX = 65;

const notifyTrainer = async (userId, { title, body, dedupeKey }) => {
  try {
    const safeTitle = clip(String(title), TITLE_MAX);
    const safeBody = clip(String(body), BODY_MAX);
    const campaign = await Notification.create({
      title: safeTitle,
      body: safeBody,
      category: 'service',
      route: '',
      filter: {},
      audienceSummary: 'Automatic: trainer earnings',
      source: 'auto',
      autoKey: 'trainer-earnings',
      status: 'sending'
    });
    const result = await deliverItems(campaign, [{ userId, title: safeTitle, body: safeBody, dedupeKey }]);
    campaign.stats = { ...result, skippedOptOut: 0 };
    campaign.status = 'sent';
    campaign.sentAt = new Date();
    await campaign.save();
  } catch (error) {
    console.error('Could not send the trainer notification:', error.message);
  }
};

module.exports = { notifyTrainer };
