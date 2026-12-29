const TAG_GROUPS = {
  cuisine: 'cuisines',
  cookingStyle: 'cookingStyles',
  dishType: 'dishTypes'
};

const TAG_FIELDS = Object.values(TAG_GROUPS);

const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 30;

const cleanTagList = (tags) => {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  return tags
    .map((tag) => (typeof tag === 'string' ? tag.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH) : ''))
    .filter((tag) => {
      const key = tag.toLowerCase();
      if (!tag || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_TAGS);
};

module.exports = { TAG_GROUPS, TAG_FIELDS, MAX_TAG_LENGTH, cleanTagList };
