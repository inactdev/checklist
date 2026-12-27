// Combines two copies of the lists without losing what either one added or
// changed. The app and the sync service both use it, so it must not touch the
// page or the phone's storage.
//
// { version: 1, lists: [{ id, name, pos, at, items: [{ id, text, done, pos, at }] }], gone: { id: time } }
// `pos` is the order, `at` says when each field was last set, and `gone` says
// what was deleted. Lists saved before syncing have none of these.

// Whether this is lists at all. What fails this is never saved.
export function valid(data) {
  const isText = (value) => typeof value === 'string';
  return (
    data?.version === 1 &&
    Array.isArray(data.lists) &&
    data.lists.every(
      (list) =>
        isText(list?.id) &&
        isText(list.name) &&
        Array.isArray(list.items) &&
        list.items.every((item) => isText(item?.text) && typeof item.done === 'boolean'),
    )
  );
}

// Fills in what older data lacks. An item's id comes from its words, so that the
// same backup file loaded on two devices does not double everything.
export function complete(data) {
  const next = structuredClone(data);
  next.lists.forEach((list, i) => {
    list.pos ??= i;
    const taken = new Set();
    list.items.forEach((item, j) => {
      // Two items with one id would become one, so an id that is taken counts as
      // none. The words "Corn/1" can ask for the id of a second "Corn".
      if (item.id == null || taken.has(item.id)) {
        const words = `${list.id}/${item.text}`;
        item.id = words;
        for (let nth = 1; taken.has(item.id); nth++) item.id = `${words}/${nth}`;
      }
      taken.add(item.id);
      item.pos ??= j;
    });
  });
  next.gone ??= {};
  return next;
}

const deleted = (gone, id) => Object.hasOwn(gone, id);
const order = (a, b) => a.pos - b.pos || (a.id < b.id ? -1 : 1);

// One list or item as two copies know it: for each field, the later change wins.
function entry(a, b, fields) {
  const out = { id: (a ?? b).id };
  const at = {};
  for (const field of fields) {
    const when = (x) => (x ? (x.at?.[field] ?? 0) : -1);
    // A tie has to come out the same whichever copy is first.
    const later = when(a) > when(b) || (when(a) === when(b) && JSON.stringify(a[field]) >= JSON.stringify(b[field]));
    const from = later ? a : b;
    out[field] = from[field];
    if (from.at?.[field]) at[field] = from.at[field];
  }
  if (Object.keys(at).length) out.at = at;
  return out;
}

// [[inA, inB]] for every id in either.
function pairs(a, b) {
  const both = new Map(a.map((x) => [x.id, [x]]));
  for (const y of b) {
    const pair = both.get(y.id);
    if (pair) pair[1] = y;
    else both.set(y.id, [undefined, y]);
  }
  return [...both.values()];
}

export function merge(a, b) {
  const x = complete(a);
  const y = complete(b);
  const gone = { ...x.gone };
  for (const [id, time] of Object.entries(y.gone)) gone[id] = Math.max(time, deleted(gone, id) ? gone[id] : 0);

  const lists = pairs(x.lists, y.lists)
    .map(([p, q]) => {
      const items = pairs(p?.items ?? [], q?.items ?? [])
        .map(([i, j]) => entry(i, j, ['text', 'done', 'pos']))
        // Deleted stays deleted, even if another device ticked or renamed it since.
        .filter((item) => !deleted(gone, item.id))
        .sort(order);
      return { ...entry(p, q, ['name', 'pos']), items };
    })
    // A deleted list comes back if it holds items the deleting device never saw.
    .filter((list) => !deleted(gone, list.id) || list.items.length)
    .sort(order);
  return { version: 1, lists, gone };
}
