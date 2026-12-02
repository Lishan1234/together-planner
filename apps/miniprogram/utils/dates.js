function pad(value) { return String(value).padStart(2, '0'); }
function chinaNow() { const date = new Date(Date.now() + 8 * 3600000); return { date: date.toISOString().slice(0, 10), time: pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) }; }
function validDate(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01' || value > '2199-12-31') return false; const date = new Date(value + 'T12:00:00Z'); return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value; }
function addDays(value, amount) { const date = new Date(value + 'T12:00:00Z'); date.setUTCDate(date.getUTCDate() + amount); return date.toISOString().slice(0, 10); }
function weekOf(value) { const day = new Date(value + 'T12:00:00Z').getUTCDay(); return addDays(value, -((day + 6) % 7)); }
function minutes(value) { const parts = value.split(':').map(Number); return parts[0] * 60 + parts[1]; }
function time(value) { return pad(Math.floor(value / 60)) + ':' + pad(value % 60); }
function weekday(value) { return ['日', '一', '二', '三', '四', '五', '六'][new Date(value + 'T12:00:00Z').getUTCDay()]; }
function label(value) { return value.slice(5).replace('-', '.') + ' 周' + weekday(value); }
function workday(model, value) { return Object.prototype.hasOwnProperty.call(model.workdays, value) ? model.workdays[value] : ![0, 6].includes(new Date(value + 'T12:00:00Z').getUTCDay()); }
function savedWeek() { try { const value = wx.getStorageSync('together.week'); if (validDate(value) && weekOf(value) === value && validDate(addDays(value, 6))) return value; } catch (_) {} return weekOf(chinaNow().date); }
function saveWeek(value) { try { wx.setStorageSync('together.week', value); } catch (_) {} }
module.exports = { chinaNow, validDate, addDays, weekOf, minutes, time, weekday, label, workday, savedWeek, saveWeek };
