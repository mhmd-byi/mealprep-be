const labels = require('../controllers/labelSettingsController');
const texts = require('../controllers/labelTextController');

const labelRoutes = function(app) {
  app.route('/admin/label-settings').get(labels.getLabelSettings).put(labels.updateLabelSettings);
  app.route('/admin/label-texts').get(texts.listLabelTexts);
  app.route('/admin/label-texts/customer/:userId').put(texts.saveCustomerLabel).delete(texts.removeCustomerLabel);
  app.route('/admin/label-texts/edit').put(texts.saveLabelEdit);
  app.route('/admin/label-texts/edit/:date/:slot/:userId').delete(texts.removeLabelEdit);
};

module.exports = { labelRoutes };
