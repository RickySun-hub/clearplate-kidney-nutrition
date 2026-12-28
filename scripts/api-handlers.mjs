import { readdir } from 'node:fs/promises';

// Match the flat file-based API used by the deployment. No request path is
// ever interpolated into a module import.
const directory = new URL('../api/', import.meta.url);
const files = (await readdir(directory)).filter(name => /^[a-z0-9-]+\.js$/.test(name));
export const handlers = new Map(await Promise.all(files.map(async name => {
  const { default: handler } = await import(new URL(name, directory));
  if (typeof handler !== 'function') throw Error('Missing handler for ' + name);
  return ['/api/' + name.slice(0, -3), handler];
})));
