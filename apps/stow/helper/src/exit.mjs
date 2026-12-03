// @ts-check
// Exit codes (API choice): 0 success; 1 any other failure; 2 usage error or `connect` without a terminal (S33);
// 3 store refused (S73) or store root mismatch (S155); 4 environment refused (S13, S94 node version).
export const EXIT = Object.freeze({ ok: 0, failure: 1, usage: 2, store: 3, environment: 4 });
