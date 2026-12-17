const debt = new Map<unknown, unknown[]>();
/** Test-only diagnostics retain original cleanup failures; never a closure/cleanup grant. */
export function inspectFixtureCleanupDebt(
  original: unknown,
): readonly unknown[] {
  return [...(debt.get(original) ?? [])];
}
export async function runWithCleanupDebt<T>(
  work: () => Promise<T>,
  close: () => Promise<void>,
): Promise<T> {
  let failed = false,
    original: unknown;
  try {
    return await work();
  } catch (error) {
    failed = true;
    original = error;
    throw error;
  } finally {
    try {
      await close();
    } catch (error) {
      if (!failed) throw error;
      const errors = debt.get(original) ?? [];
      errors.push(error);
      debt.set(original, errors);
    }
  }
}
