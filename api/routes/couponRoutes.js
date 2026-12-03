const coupons = require('../controllers/couponController');

const couponRoutes = function (app) {
  app.route('/coupons/check').post(coupons.checkCode);
  app.route('/coupons/offers').post(coupons.getOffers);

  app.route('/admin/coupons').get(coupons.listCoupons).post(coupons.createCoupon);
  app.route('/admin/coupons/customers').get(coupons.searchCustomers);
  app.route('/admin/coupons/:couponId').get(coupons.getCoupon).put(coupons.updateCoupon).delete(coupons.deleteCoupon);
  app.route('/admin/coupons/:couponId/active').patch(coupons.setCouponActive);
};

module.exports = { couponRoutes };
