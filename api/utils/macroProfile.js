const UNITS = ['metric', 'imperial'];
const GENDERS = ['male', 'female'];
const ACTIVITIES = ['sedentary', 'light', 'moderate', 'high'];
const GOALS = ['lose', 'maintain', 'gain'];

const INVALID = { error: 'Please check your macro calculator details and try again.' };

const formText = (value) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^[\d.]{0,10}$/.test(text) ? text : null;
};

const inRange = (value, min, max) => {
  const number = Number(value);
  return Number.isFinite(number) && number >= min && number <= max ? Math.round(number * 10) / 10 : null;
};

const label = (value) => (typeof value === 'string' ? value.trim().slice(0, 80) : '');

const cleanMacroProfile = (body = {}) => {
  const form = body.form && typeof body.form === 'object' ? body.form : {};
  if (!UNITS.includes(form.units) || !GENDERS.includes(form.gender)) return INVALID;
  if (!ACTIVITIES.includes(form.activity) || !GOALS.includes(form.goal)) return INVALID;

  const texts = {
    age: formText(form.age),
    weight: formText(form.weight),
    heightCm: formText(form.heightCm),
    heightFt: formText(form.heightFt),
    heightIn: formText(form.heightIn)
  };
  if (Object.values(texts).some((value) => value === null)) return INVALID;

  const numbers = {
    age: inRange(body.age, 15, 80),
    weightKg: inRange(body.weightKg, 30, 250),
    heightCm: inRange(body.heightCm, 120, 230),
    calories: inRange(body.calories, 800, 8000),
    protein: inRange(body.protein, 0, 1000),
    carbs: inRange(body.carbs, 0, 2000),
    fat: inRange(body.fat, 0, 1000),
    mealCalories: inRange(body.mealCalories, 0, 4000),
    mealProtein: inRange(body.mealProtein, 0, 500),
    mealCarbs: inRange(body.mealCarbs, 0, 1000),
    mealFat: inRange(body.mealFat, 0, 500),
    homeCalories: inRange(body.homeCalories, 0, 8000)
  };
  if (Object.values(numbers).some((value) => value === null)) return INVALID;

  return {
    value: {
      form: {
        units: form.units,
        gender: form.gender,
        ...texts,
        activity: form.activity,
        goal: form.goal,
        followsKeto: form.followsKeto === true
      },
      ...numbers,
      carbTypeSlug: label(body.carbTypeSlug),
      carbTypeName: label(body.carbTypeName),
      savedAt: new Date()
    }
  };
};

module.exports = { cleanMacroProfile };
