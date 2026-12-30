const mongoose = require('mongoose');
const DashboardBanner = require('../models/dashboardBannerModel');
const { BANNER_LINKS } = require('../models/dashboardBannerModel');
const { requireAdmin } = require('../utils/requireAdmin');
const { keyFromUrl, deleteImageByUrl } = require('../utils/s3Storage');

const MAX_BANNERS = 8;
const MAX_BUTTON_TEXT = 30;

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || '')) && /^[a-f0-9]{24}$/i.test(String(value));

const isBannerImage = (url) => {
  const key = typeof url === 'string' ? keyFromUrl(url) : null;
  return Boolean(key && key.startsWith('banner-'));
};

const publicShape = (banner) => ({
  _id: banner._id,
  imageUrl: banner.imageUrl,
  buttonText: banner.buttonLink ? banner.buttonText : '',
  buttonLink: banner.buttonText ? banner.buttonLink : ''
});

const adminShape = (banner) => ({
  _id: banner._id,
  imageUrl: banner.imageUrl,
  buttonText: banner.buttonText,
  buttonLink: banner.buttonLink,
  isActive: banner.isActive,
  sortOrder: banner.sortOrder
});

const cleanBanner = (body, existing) => {
  const value = {};
  if (body.imageUrl !== undefined || !existing) {
    if (!isBannerImage(body.imageUrl)) return { error: 'Upload a banner image.' };
    value.imageUrl = body.imageUrl;
  }
  if (body.buttonText !== undefined) {
    const text = typeof body.buttonText === 'string' ? body.buttonText.trim() : '';
    if (text.length > MAX_BUTTON_TEXT) return { error: `Keep the button text to ${MAX_BUTTON_TEXT} characters or fewer.` };
    value.buttonText = text;
  }
  if (body.buttonLink !== undefined) {
    if (!BANNER_LINKS.includes(body.buttonLink)) return { error: 'Choose where the button should go.' };
    value.buttonLink = body.buttonLink;
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') return { error: 'isActive must be true or false.' };
    value.isActive = body.isActive;
  }
  const text = value.buttonText !== undefined ? value.buttonText : existing ? existing.buttonText : '';
  const link = value.buttonLink !== undefined ? value.buttonLink : existing ? existing.buttonLink : '';
  if (text && !link) return { error: 'Choose where the button should go, or clear the button text.' };
  if (link && !text) return { error: 'Add the button text, or choose "No button".' };
  return { value };
};

const sortedBanners = (filter = {}) => DashboardBanner.find(filter).sort({ sortOrder: 1, _id: 1 }).lean();

const getDashboardBanners = async (req, res) => {
  try {
    const [total, banners] = await Promise.all([DashboardBanner.countDocuments(), sortedBanners({ isActive: true })]);
    res.json({ useDefaults: total === 0, banners: banners.map(publicShape) });
  } catch (error) {
    console.error('Error loading dashboard banners:', error);
    res.status(500).json({ message: 'Could not load the banners.' });
  }
};

const listAdminBanners = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const banners = await sortedBanners();
    res.json({ banners: banners.map(adminShape), maxBanners: MAX_BANNERS });
  } catch (error) {
    console.error('Error listing dashboard banners:', error);
    res.status(500).json({ message: 'Could not load the banners.' });
  }
};

const createBanner = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if ((await DashboardBanner.countDocuments()) >= MAX_BANNERS) {
      return res.status(400).json({ message: `You can have up to ${MAX_BANNERS} banners. Delete one to add another.` });
    }
    const cleaned = cleanBanner(req.body || {}, null);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const last = await DashboardBanner.findOne().sort({ sortOrder: -1 }).lean();
    const banner = await DashboardBanner.create({ ...cleaned.value, sortOrder: (last ? last.sortOrder : 0) + 1 });
    res.status(201).json(adminShape(banner));
  } catch (error) {
    console.error('Error creating dashboard banner:', error);
    res.status(500).json({ message: 'Could not save the banner.' });
  }
};

const updateBanner = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.bannerId)) return res.status(404).json({ message: 'Banner not found.' });
    const banner = await DashboardBanner.findById(req.params.bannerId);
    if (!banner) return res.status(404).json({ message: 'Banner not found.' });
    const cleaned = cleanBanner(req.body || {}, banner);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const oldImage = banner.imageUrl;
    Object.assign(banner, cleaned.value);
    await banner.save();
    if (oldImage !== banner.imageUrl && isBannerImage(oldImage)) await deleteImageByUrl(oldImage);
    res.json(adminShape(banner));
  } catch (error) {
    console.error('Error updating dashboard banner:', error);
    res.status(500).json({ message: 'Could not save the banner.' });
  }
};

const deleteBanner = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.bannerId)) return res.status(404).json({ message: 'Banner not found.' });
    const banner = await DashboardBanner.findByIdAndDelete(req.params.bannerId).lean();
    if (!banner) return res.status(404).json({ message: 'Banner not found.' });
    if (isBannerImage(banner.imageUrl)) await deleteImageByUrl(banner.imageUrl);
    res.json({ message: 'Banner deleted.' });
  } catch (error) {
    console.error('Error deleting dashboard banner:', error);
    res.status(500).json({ message: 'Could not delete the banner.' });
  }
};

const reorderBanners = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const ids = Array.isArray(req.body && req.body.ids) ? req.body.ids.map(String) : null;
    const existing = (await DashboardBanner.find({}, '_id').lean()).map((banner) => String(banner._id));
    const sameSet = ids && ids.length === existing.length && new Set(ids).size === ids.length && ids.every((id) => existing.includes(id));
    if (!sameSet) return res.status(400).json({ message: 'The banner list changed. Refresh the page and try again.' });
    await DashboardBanner.bulkWrite(ids.map((id, index) => ({ updateOne: { filter: { _id: id }, update: { $set: { sortOrder: index + 1 } } } })));
    const banners = await sortedBanners();
    res.json({ banners: banners.map(adminShape), maxBanners: MAX_BANNERS });
  } catch (error) {
    console.error('Error reordering dashboard banners:', error);
    res.status(500).json({ message: 'Could not change the order.' });
  }
};

module.exports = {
  MAX_BANNERS,
  isBannerImage,
  getDashboardBanners,
  listAdminBanners,
  createBanner,
  updateBanner,
  deleteBanner,
  reorderBanners
};
