/** A compiled runtime binding describes the stores it actually installs.
 *  Merely reading the binding list must never open a database or start a worker.
 */
export function mysqlStoreFactory<const Modules extends readonly string[], Args extends unknown[], Stores>(
  modules: Modules,
  create: (...args: Args) => Stores,
): { readonly modules: Modules; create(...args: Args): Stores } {
  return { modules, create };
}
