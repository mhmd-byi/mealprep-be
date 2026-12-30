const labels = require('../controllers/labelSettingsController');

const labelRoutes = function(app) {
  app.route('/admin/label-settings').get(labels.getLabelSettings).put(labels.updateLabelSettings);
};

module.exports = { labelRoutes };
