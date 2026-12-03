// Checker v1.5 helpers for the review tests: a deadline for a call that must end (a red run must fail, not hang).
export function within(promise, ms, label = 'call') {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} did not end within ${ms} ms`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
