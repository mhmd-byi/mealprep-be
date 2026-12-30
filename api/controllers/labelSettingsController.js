const LabelSettings = require('../models/labelSettingsModel');
const { requireAdmin } = require('../utils/requireAdmin');
const { LABEL_DEFAULTS, mergeLabelDesign, cleanLabelDesign } = require('../utils/labelDesign');

const shape = (doc) => ({
  design: mergeLabelDesign(doc && doc.design),
  defaults: mergeLabelDesign(LABEL_DEFAULTS),
  updatedAt: doc ? doc.updatedAt : null,
  updatedByName: doc ? doc.updatedByName : ''
});

const getLabelSettings = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    res.json(shape(await LabelSettings.findOne().lean()));
  } catch (error) {
    console.error('Error loading label settings:', error);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
};

const updateLabelSettings = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const cleaned = cleanLabelDesign(req.body && req.body.design);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const doc = await LabelSettings.findOneAndUpdate(
      {},
      {
        $set: {
          design: cleaned.value,
          updatedById: admin._id,
          updatedByName: `${admin.firstName || ''} ${admin.lastName || ''}`.trim() || admin.email || 'Admin'
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    res.json(shape(doc));
  } catch (error) {
    console.error('Error saving label settings:', error);
    res.status(500).json({ message: 'Something went wrong. Please try again.' });
  }
};

module.exports = {
  getLabelSettings,
  updateLabelSettings
};
