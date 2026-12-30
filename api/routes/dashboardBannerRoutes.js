const {
  getDashboardBanners,
  listAdminBanners,
  createBanner,
  updateBanner,
  deleteBanner,
  reorderBanners
} = require('../controllers/dashboardBannerController');

const dashboardBannerRoutes = function(app) {
  app.route('/dashboard-banners').get(getDashboardBanners);
  app.route('/admin/dashboard-banners').get(listAdminBanners).post(createBanner);
  app.route('/admin/dashboard-banners/order').put(reorderBanners);
  app.route('/admin/dashboard-banners/:bannerId').put(updateBanner).delete(deleteBanner);
};

module.exports = { dashboardBannerRoutes };
