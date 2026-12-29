require('dotenv').config();
const mongoose = require('mongoose');
const MealTagOption = require('./api/models/mealTagOptionModel');
const MealCategory = require('./api/models/mealCategoryModel');

const MONGODB_URL = process.env.MONGODB_URL;
const isLive = process.argv.includes('--live');

if (!MONGODB_URL) {
  console.error('ERROR: MONGODB_URL is not set in .env');
  process.exit(1);
}

const SEED_TAGS = {
  cuisine: ['Indian', 'Chinese', 'Continental', 'Italian', 'Lebanese', 'Mediterranean', 'Thai', 'Other'],
  cookingStyle: ['Grilled', 'Tandoori', 'BBQ', 'Fried', 'Stir-fried', 'Steamed', 'Roasted', 'Baked', 'Creamy', 'Fresh'],
  dishType: ['Cutlet', 'Tikka', 'Curry', 'Rice', 'Pasta', 'Salad', 'Sandwich', 'Bowl']
};

const SEED_CATEGORIES = [
  { name: 'Protein', color: '#e34948' },
  { name: 'Carbs', color: '#eda100' },
  { name: 'Salad', color: '#1baf7a' }
];

async function run() {
  console.log(`Connecting to MongoDB... (${isLive ? 'LIVE run, will write changes' : 'DRY RUN, no changes will be written'})\n`);
  await mongoose.connect(MONGODB_URL, { useNewUrlParser: true, useUnifiedTopology: true });
  console.log('Connected.\n');

  let created = 0;
  let skipped = 0;

  for (const group of Object.keys(SEED_TAGS)) {
    const existing = await MealTagOption.find({ group });
    const existingLabels = new Set(existing.map((option) => option.label.toLowerCase()));
    let nextOrder = existing.reduce((max, option) => Math.max(max, option.sortOrder || 0), 0);

    for (const label of SEED_TAGS[group]) {
      if (existingLabels.has(label.toLowerCase())) {
        console.log(`  [skip] ${group}: "${label}" already exists.`);
        skipped++;
        continue;
      }
      nextOrder++;
      console.log(`  [create] ${group}: "${label}"`);
      created++;
      if (isLive) await MealTagOption.create({ group, label, sortOrder: nextOrder });
    }
  }

  const categories = await MealCategory.find();
  const categoryNames = new Set(categories.map((category) => category.name.toLowerCase()));
  for (const category of SEED_CATEGORIES) {
    if (categoryNames.has(category.name.toLowerCase())) {
      console.log(`  [skip] category: "${category.name}" already exists.`);
      skipped++;
      continue;
    }
    console.log(`  [create] category: "${category.name}"`);
    created++;
    if (isLive) await MealCategory.create(category);
  }

  console.log('\nSeed summary:');
  console.log(`  Created: ${created}`);
  console.log(`  Skipped (already existed): ${skipped}`);
  console.log(`  Mode: ${isLive ? 'LIVE (changes written)' : 'DRY RUN (nothing written, re-run with --live to apply)'}`);
  console.log('  Nothing is deleted. Remove old categories by hand on the Meal Categories page.\n');

  await mongoose.disconnect();
}

run().catch((error) => {
  console.error('Seed failed:', error.message);
  process.exit(1);
});
