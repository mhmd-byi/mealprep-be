const inventory = require('../controllers/inventoryController');

const inventoryRoutes = function(app) {
  app.route('/admin/inventory/categories').get(inventory.listCategories).post(inventory.createCategory);
  app.route('/admin/inventory/categories/:categoryId').put(inventory.updateCategory).delete(inventory.deleteCategory);
  app.route('/admin/inventory/items').get(inventory.listItems).post(inventory.createItem);
  app.route('/admin/inventory/items/:itemId').put(inventory.updateItem).delete(inventory.deleteItem);
  app.route('/admin/inventory/items/:itemId/history').get(inventory.itemHistory);
  app.route('/admin/inventory/opening').put(inventory.saveOpeningBalances);
  app.route('/admin/inventory/movements').get(inventory.listMovements);
  app.route('/admin/inventory/movements/:movementId').delete(inventory.deleteMovement);
  app.route('/admin/inventory/purchases').post(inventory.createPurchase);
  app.route('/admin/inventory/purchases/:movementId').put(inventory.updatePurchase);
  app.route('/admin/inventory/wastage').post(inventory.createWastage);
  app.route('/admin/inventory/wastage/:movementId').put(inventory.updateWastage);
  app.route('/admin/inventory/stock-count').post(inventory.saveStockCount);
  app.route('/admin/inventory/summary').get(inventory.stockSummary);
  app.route('/admin/inventory/recipes').get(inventory.listRecipes);
  app.route('/admin/inventory/recipes/:libraryItemId').get(inventory.getRecipe).put(inventory.saveRecipe);
  app.route('/admin/inventory/usage').get(inventory.listUsageRuns);
  app.route('/admin/inventory/usage/recalculate').post(inventory.recalculateUsage);
};

module.exports = { inventoryRoutes };
