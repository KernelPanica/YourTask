/** Repository callbacks can share one database transaction. Preserve their order and bound concurrency. */
type Job<T, R> = (value: T, index: number, array: readonly T[]) => R | Promise<R>;
export async function mapSeries<T, R>(values: readonly T[], run: Job<T, R>): Promise<R[]> {
  const result: R[] = [];
  for (const [index, value] of values.entries()) result.push(await run(value, index, values));
  return result;
}
export async function filterSeries<T>(values: readonly T[], accept: Job<T, unknown>): Promise<T[]> {
  const result: T[] = [];
  for (const [index, value] of values.entries()) if (await accept(value, index, values)) result.push(value);
  return result;
}
export async function flatMapSeries<T, R>(values: readonly T[], run: Job<T, R | readonly R[]>): Promise<R[]> {
  const result: R[] = [];
  for (const [index, value] of values.entries()) {
    const item = await run(value, index, values);
    if (Array.isArray(item)) result.push(...item);
    else result.push(item as R);
  }
  return result;
}
export async function someSeries<T>(values: readonly T[], accept: Job<T, unknown>) {
  for (const [index, value] of values.entries()) if (await accept(value, index, values)) return true;
  return false;
}
export async function everySeries<T>(values: readonly T[], accept: Job<T, unknown>) {
  for (const [index, value] of values.entries()) if (!(await accept(value, index, values))) return false;
  return true;
}
export async function findSeries<T>(values: readonly T[], accept: Job<T, unknown>) {
  for (const [index, value] of values.entries()) if (await accept(value, index, values)) return value;
  return undefined;
}
export async function forEachSeries<T>(values: readonly T[], run: Job<T, unknown>) {
  for (const [index, value] of values.entries()) await run(value, index, values);
}
