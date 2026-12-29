const {
  getMealTagOptions,
  createMealTagOption,
  updateMealTagOption,
  deleteMealTagOption
} = require('../controllers/mealTagOptionController');

const mealTagOptionRoutes = function(app) {
  app.route('/meal-tag-options').get(getMealTagOptions).post(createMealTagOption);
  app.route('/meal-tag-options/:optionId').put(updateMealTagOption).delete(deleteMealTagOption);
};

module.exports = {
  mealTagOptionRoutes
};
