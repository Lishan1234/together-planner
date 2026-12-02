const activity = require('./activity');
function timestamp(value) {
  const date = new Date(Date.parse(value) + 8 * 3600000);
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 16).replace('T', ' ') : '时间未记录';
}
function list(model, requestedPage) {
  const source = (model.requirements || []).map((item, index) => ({ item, index }));
  source.sort((left, right) => Date.parse(right.item.createdAt) - Date.parse(left.item.createdAt) || right.index - left.index);
  const pageCount = Math.max(1, Math.ceil(source.length / 20));
  const pageIndex = Math.max(0, Math.min(requestedPage || 0, pageCount - 1));
  const requirements = source.slice(pageIndex * 20, (pageIndex + 1) * 20).map(({ item }) => ({ id: item.id, content: item.content, person: activity.who(item.author), timeText: timestamp(item.createdAt) }));
  return { requirements, pageIndex, pageCount };
}
module.exports = { list };
