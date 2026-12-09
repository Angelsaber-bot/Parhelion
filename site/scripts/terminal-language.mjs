const locale = process.env.LC_ALL ||
  process.env.LC_MESSAGES ||
  process.env.LANG ||
  Intl.DateTimeFormat().resolvedOptions().locale;
const chinese = /^zh(?:[-_.]|$)/i.test(locale);
export const terminalText = (zh, en) => chinese ? zh : en;
