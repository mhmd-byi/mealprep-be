const express = require('express');

const app = express();
const cors = require("cors");
const port = process.env.PORT || 3001;
require('dotenv').config()
const mongoose = require('mongoose');
require('./api/jobs/mealJobs');
require('./api/jobs/reminderJobs');
require('./api/jobs/notificationJobs');
require('./api/jobs/alacarteJobs');
require('./api/jobs/subscriptionSnapshotJob');

// eslint-disable-next-line no-unused-vars
const Task = require('./api/models/todoListModel');
// created model loading here

const bodyParser = require('body-parser');
const todoRoutes = require('./api/routes/todoListRoutes');
const userRoutes = require('./api/routes/userRoutes');
const mealRoutes = require('./api/routes/mealRoutes');
const subscriptionRoutes = require('./api/routes/subscriptionRoutes');
const activityRoutes = require('./api/routes/activityRoutes');
const holidayRoutes = require('./api/routes/holidayRoutes');
const expenseRoutes = require('./api/routes/expenseRoutes');
const expenseCategoryRoutes = require('./api/routes/expenseCategoryRoutes');
const adminSubscriptionRoutes = require('./api/routes/adminSubscriptionRoutes');
const financeRoutes = require('./api/routes/financeRoutes');
const mealCategoryRoutes = require('./api/routes/mealCategoryRoutes');
const mealLibraryRoutes = require('./api/routes/mealLibraryRoutes');
const tasteOptionRoutes = require('./api/routes/tasteOptionRoutes');
const mealTagOptionRoutes = require('./api/routes/mealTagOptionRoutes');
const walletRoutes = require('./api/routes/walletRoutes');
const dashboardBannerRoutes = require('./api/routes/dashboardBannerRoutes');
const inventoryRoutes = require('./api/routes/inventoryRoutes');
const labelRoutes = require('./api/routes/labelRoutes');
const professionOptionRoutes = require('./api/routes/professionOptionRoutes');
const noteRoutes = require('./api/routes/noteRoutes');
const feedbackRoutes = require('./api/routes/feedbackRoutes');
const adminUploadRoutes = require('./api/routes/adminUploadRoutes');
const notificationRoutes = require('./api/routes/notificationRoutes');
const alacarteRoutes = require('./api/routes/alacarteRoutes');
const planRoutes = require('./api/routes/planRoutes');
const catalogLogRoutes = require('./api/routes/catalogLogRoutes');
const carbTypeRoutes = require('./api/routes/carbTypeRoutes');
const contactMessageRoutes = require('./api/routes/contactMessageRoutes');
const couponRoutes = require('./api/routes/couponRoutes');

const corsOptions = {
  origin: '*', // Adjust this to match the domain you want to allow
  methods: "GET,HEAD,PUT,PATCH,POST,DELETE",
  allowedHeaders: ['Content-Type', 'Authorization'],
  preflightContinue: false,
  optionsSuccessStatus: 204
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// mongoose instance connection url connection
mongoose.Promise = global.Promise;
mongoose
  .connect(process.env.MONGODB_URL, {
    useNewUrlParser: true,
    useUnifiedTopology: true
  }).then(() => {
    console.log('database connected')
  })
  .catch(err => {
    console.log('Unable to connect', err);
  });

app.use(['/user/:userId/profile-photo', '/admin/upload-image'], bodyParser.json({ limit: '3mb' }));
app.use(bodyParser.urlencoded({ extended: true }));
app.use(
  bodyParser.json({
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  })
);

app.get('/', (req, res) => {
  res.send('Hello');
});

app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    dbConnected: mongoose.connection.readyState === 1,
    uptime: process.uptime(),
    timestamp: new Date().toISOString()
  });
});

todoRoutes.todoListRoutes(app); // register the route
userRoutes.userRoutes(app); // register the route
mealRoutes.mealRoutes(app); // register meal routes
subscriptionRoutes.subscriptionRoutes(app); // register subscription routes
activityRoutes.activityRoutes(app); // register activity routes
holidayRoutes.holidayRoutes(app); // register holiday routes
expenseRoutes.expenseRoutes(app); // register expense routes
expenseCategoryRoutes.expenseCategoryRoutes(app); // register expense category management routes
adminSubscriptionRoutes.adminSubscriptionRoutes(app); // register admin subscription management routes
financeRoutes.financeRoutes(app); // register finance dashboard routes
mealCategoryRoutes.mealCategoryRoutes(app); // register meal category management routes
mealLibraryRoutes.mealLibraryRoutes(app); // register meal library routes
tasteOptionRoutes.tasteOptionRoutes(app); // register taste preference option routes
mealTagOptionRoutes.mealTagOptionRoutes(app);
walletRoutes.walletRoutes(app);
dashboardBannerRoutes.dashboardBannerRoutes(app);
inventoryRoutes.inventoryRoutes(app);
labelRoutes.labelRoutes(app);
professionOptionRoutes.professionOptionRoutes(app); // register profession option routes
noteRoutes.noteRoutes(app); // register notes and note category routes
feedbackRoutes.feedbackRoutes(app); // register customer feedback route
adminUploadRoutes.adminUploadRoutes(app);
notificationRoutes.notificationRoutes(app);
alacarteRoutes.alacarteRoutes(app);
planRoutes.planRoutes(app);
catalogLogRoutes.catalogLogRoutes(app);
carbTypeRoutes.carbTypeRoutes(app);
contactMessageRoutes.contactMessageRoutes(app);
couponRoutes.couponRoutes(app);

app.listen(port, () => {
  console.log('Node.js + MongoDB RESTful API server started on: ' + port);
});
