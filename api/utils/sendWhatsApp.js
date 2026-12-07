const axios = require('axios');

const toWhatsAppNumber = (mobile) => {
  const digits = String(mobile || '').replace(/\D/g, '');
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
};

const aisensyErrorText = (error) => {
  const response = error && error.response;
  if (!response) return (error && error.message) || 'Unknown error';
  const body = typeof response.data === 'string' ? response.data : JSON.stringify(response.data);
  return `HTTP ${response.status}: ${String(body || '').slice(0, 500)}`;
};

// Shared AiSensy sender for every WhatsApp business notification in this
// app (same account already used for mobile OTP and the plan-ending
// reminder). WhatsApp only allows pre-approved templates — there's no
// free-text send — so each event type gets its own campaign-name env var.
// Quietly no-ops (never throws) until that env var is set, so a new
// notification type ships safely ahead of its template's approval and
// activates the moment the env var is configured, no redeploy needed.
const sendWhatsAppMessage = async ({ campaignEnvVar, mobileNumber, customerName, templateParams }) => {
  const campaignName = process.env[campaignEnvVar];
  if (!campaignName) return false;
  if (!mobileNumber || !process.env.AISENSY_URL || !process.env.AISENSY_API_KEY) {
    console.error(`Missing AISENSY configuration or mobile number for ${campaignEnvVar}`);
    return false;
  }
  try {
    await axios({
      method: 'POST',
      url: process.env.AISENSY_URL,
      data: {
        apiKey: process.env.AISENSY_API_KEY,
        campaignName,
        destination: toWhatsAppNumber(mobileNumber),
        userName: customerName || 'User',
        templateParams
      }
    });
    return true;
  } catch (error) {
    console.error(`WhatsApp send failed for ${campaignEnvVar} (campaign "${campaignName}"): ${aisensyErrorText(error)}`);
    return false;
  }
};

module.exports = { sendWhatsAppMessage, aisensyErrorText, toWhatsAppNumber };
