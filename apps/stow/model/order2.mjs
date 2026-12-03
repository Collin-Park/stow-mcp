// Explicit-state exploration of frames 5-8 (QR method, v1.2, section 2.4/2.8) with an unreliable environment.
// Honest phone + honest helper. Environment may: cut the TCP link at any moment (in-flight messages lost), crash the helper,
// fire either 120 s timer, let the owner cancel on the phone, tap Allow, type right/wrong codes, in any order.
const init = () => ({
  P: 'ALLOW_CARD', tapped: false, pActiveWritten: false, approveNextDial: false,
  H: 'WAIT_HUMAN', typedOk: false, allowSeen: false, wrong: 0, hRec: 'none',
  up: true, p2h: [], h2p: [], hDead: false, confirmSentFlag: false,
});
const key = s => JSON.stringify(s);
const clone = s => JSON.parse(JSON.stringify(s));
function* moves(s) {
  const n = (label, f) => { const t = clone(s); f(t); return [label, t]; };
  // owner on phone
  if (!s.tapped && s.P === 'ALLOW_CARD') yield n('tapAllow', t => { t.tapped = true; t.P = 'WAIT_CONFIRM'; if (t.up) t.p2h.push('allow'); });
  if (s.P === 'ALLOW_CARD' || s.P === 'WAIT_CONFIRM') yield n('phoneCancelOrTimer', t => { t.P = 'FAILED'; t.up = false; t.p2h = []; t.h2p = []; });
  // owner on helper
  if (s.H === 'WAIT_HUMAN' && !s.hDead) {
    if (!s.typedOk) yield n('typeRight', t => { t.typedOk = true; });
    if (s.wrong < 3) yield n('typeWrong', t => { t.wrong++; if (t.wrong === 3) t.H = 'FAILED'; });
    yield n('helperCancelOrTimer', t => { t.H = 'FAILED'; t.up = false; t.p2h = []; t.h2p = []; });
  }
  // helper trigger: both flags -> write pending THEN send confirm (spec 2.4 step 7)
  if (s.H === 'WAIT_HUMAN' && !s.hDead && s.typedOk && s.allowSeen) yield n('helperSendConfirm', t => { t.H = 'PENDING'; if (t.up) t.h2p.push('confirm'); });
  if (s.H === 'PENDING' && !s.hDead) yield n('helperPending10sTimeout', t => { t.H = 'FAILED'; });
  // delivery
  if (s.up && s.p2h.length && !s.hDead) yield n('deliver ' + s.p2h[0] + ' to helper', t => {
    const m = t.p2h.shift();
    if (m === 'allow' && t.H === 'WAIT_HUMAN') t.allowSeen = true;
    if (m === 'done' && t.H === 'PENDING') { t.H = 'ACTIVE'; t.hRec = 'active'; }
  });
  if (s.up && s.h2p.length) yield n('deliver confirm to phone', t => {
    t.h2p.shift();
    if (t.P === 'WAIT_CONFIRM') { t.P = 'ACTIVE'; t.pActiveWritten = true; t.approveNextDial = true; t.p2h.push('done'); }
  });
  // faults
  if (s.up) yield n('cutLink', t => { t.up = false; t.p2h = []; t.h2p = []; });
  if (!s.hDead && (s.H === 'WAIT_HUMAN' || s.H === 'PENDING')) yield n('helperCrash', t => { t.hDead = true; t.up = false; t.p2h = []; t.h2p = []; });
}
const seen = new Map(); const q = [[init(), []]]; seen.set(key(init()), []);
const viol = { I1: null, I2: null, dangling: null, danglingHelperKey: null, confirmAfterPhoneFailed: null, phoneActiveHelperDeadPending: null };
let terminal = 0;
while (q.length) {
  const [s, path] = q.shift();
  // I1: phone ACTIVE implies owner tapped AND helper had both facts
  if (s.P === 'ACTIVE' && !(s.tapped && s.typedOk && s.allowSeen) && !viol.I1) viol.I1 = path;
  // I2: helper ACTIVE implies phone ACTIVE
  if (s.H === 'ACTIVE' && s.P !== 'ACTIVE' && !viol.I2) viol.I2 = path;
  const ms = [...moves(s)];
  if (!ms.length) {
    terminal++;
    if (s.P === 'ACTIVE' && s.hRec !== 'active' && !viol.dangling) viol.dangling = { path, helperRec: s.hRec, helperState: s.H, approveNextDial: s.approveNextDial };
    if (s.P === 'FAILED' && s.hRec !== 'none' && !viol.danglingHelperKey) viol.danglingHelperKey = path;
  }
  for (const [label, t] of ms) { const k = key(t); if (!seen.has(k)) { seen.set(k, [...path, label]); q.push([t, [...path, label]]); } }
}
console.log('states explored', seen.size, 'terminal', terminal);
console.log('I1 (phone active => tap AND typed code AND allow at helper):', viol.I1 ? 'VIOLATED ' + viol.I1 : 'holds');
console.log('I2 (helper active => phone active):', viol.I2 ? 'VIOLATED ' + viol.I2 : 'holds');
console.log('Dangling phone-active / helper-not-active reachable:', viol.dangling ? JSON.stringify(viol.dangling) : 'no');
console.log('Phone FAILED but helper still holds a pending key at a terminal state:', viol.danglingHelperKey ? viol.danglingHelperKey.join(' > ') : 'no');
