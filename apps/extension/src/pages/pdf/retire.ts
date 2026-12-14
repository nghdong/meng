/**
 * The document a pdf.js viewer is given, with a way to retire it. `PDFViewer.setDocument` starts a loop that asks `getPage` for every page and never checks
 * whether the document is still the one shown. Opened over by another file, the old loop goes on: its pages land on the new file's page views, and once the
 * old document is destroyed each request fails with "Unable to get page N to initialize viewer", which Chrome lists on the extension's Errors page. Once
 * retired, `getPage` answers nothing, neither what is asked later nor what was already on the way.
 */
export function retireable<T extends { getPage(number: number): Promise<unknown> }>(doc: T): { doc: T; retire(): void } {
  let retired = false;
  const silent = new Promise<never>(() => {});
  const getPage = (number: number): Promise<unknown> => {
    if (retired) return silent;
    return doc.getPage(number).then((page) => (retired ? silent : page), (error: unknown) => (retired ? silent : Promise.reject(error)));
  };
  const proxy = new Proxy(doc, {
    get(target, key) {
      if (key === 'getPage') return getPage;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
    },
  });
  return { doc: proxy, retire: () => { retired = true; } };
}
