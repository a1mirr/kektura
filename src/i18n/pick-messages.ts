export function pickMessages<T extends Record<string, unknown>, K extends keyof T>(
  messages: T,
  keys: readonly K[],
): Pick<T, K> {
  const picked = {} as Pick<T, K>;
  for (const key of keys) {
    if (key in messages) picked[key] = messages[key];
  }
  return picked;
}
