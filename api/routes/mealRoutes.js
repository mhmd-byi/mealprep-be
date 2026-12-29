const {
    createMeal, getMeal, removeMealItem,
    updateOrCreateMealWithImages,
    customizeMealRequest,
    getCustomisedMealRequests,
    fetchMenuImages,
    deleteAnImage,
    listPublishedMenus,
    deletePublishedMenu,
    publishDayMenu,
} = require('../controllers/mealController');

const mealRoutes = function(app) {
  app.route('/meal/add-meal').post(createMeal);

  app.route('/meal/get-meal').get(getMeal);

  app.route('/meal/remove-meal-item/:mealId/:itemId').delete(removeMealItem);

  app.route('/meal/update-meal-images').put(updateOrCreateMealWithImages);

  app.route('/meal/fetch-menu-images').get(fetchMenuImages);

  app.route('/meal/delete-menu-images').delete(deleteAnImage);

  app.route('/meal/admin/menus').get(listPublishedMenus);

  app.route('/meal/admin/menu').delete(deletePublishedMenu);

  app.route('/meal/admin/day-menu').post(publishDayMenu);

  app.route('/meal/customise-meal-request').put(customizeMealRequest);

  app.route('/meal/get-customisation-requests').get(getCustomisedMealRequests);
};

module.exports = {
    mealRoutes,
}