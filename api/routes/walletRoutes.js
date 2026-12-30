const wallet = require('../controllers/walletController');

const walletRoutes = function(app) {
  app.route('/wallet').get(wallet.getMyWallet);
  app.route('/wallet/apply-referral').post(wallet.applyReferralCode);
  app.route('/referral/check').get(wallet.checkReferralCode);
  app.route('/admin/referral-settings').get(wallet.getSettings).put(wallet.updateSettings);
  app.route('/admin/referrals').get(wallet.listReferrals);
  app.route('/admin/wallet-summary').get(wallet.walletSummary);
  app.route('/admin/wallet/:userId').get(wallet.getCustomerWallet);
  app.route('/admin/wallet/:userId/adjust').post(wallet.adjustCustomerWallet);
  app.route('/admin/wallet/:userId/payout').post(wallet.payoutCustomerWallet);
  app.route('/admin/wallet-balances').get(wallet.listWalletBalances);
  app.route('/admin/wallet-payouts').get(wallet.listPayouts);
  app.route('/admin/wallet-payouts/:id/undo').post(wallet.undoPayout);
};

module.exports = {
  walletRoutes
};
