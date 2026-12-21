// Appli Garage : ouverture à distance et gestion des contacts.
// Tout passe par le serveur MQTT ; chaque commande est signée avec la clé de ce contact.
'use strict';
const APP_VERSION = '1.3.0';
const C = window.GarageCrypto;
const $ = id => document.getElementById(id);
const STORE = 'garage.acces';
const DAYS = ['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'];
const ROLES = ['Invité', 'Famille', 'Administrateur'];

let acc = null, key = null, client = null, online = null, brokerOk = false, state = null, removed = false;
let pending = new Map(), editing = null, lastInvite = '', lastStateT = 0, checking = false;

function say(id, t, kind) { $(id).textContent = t || ''; $(id).className = 'msg' + (kind ? ' ' + kind : ''); }

// ---------- Lien d'invitation ----------
function parseInvite(text) {
  const m = String(text).match(/#j=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("Ce n'est pas un lien d'invitation du garage.");
  const j = JSON.parse(C.dec.decode(C.unb64url(m[1])));
  if (j.v !== 1 || !j.w || !j.g || !j.c || !/^[0-9a-f]{32}$/.test(j.k)) throw new Error('Lien incomplet ou abîmé.');
  return j;
}
function inviteLink(j) {
  return location.origin + location.pathname + '#j=' + C.b64url(C.enc.encode(JSON.stringify(j)));
}
function usePasted() {
  try { const j = parseInvite($('paste').value.trim()); localStorage.setItem(STORE, JSON.stringify(j)); start(j); }
  catch (e) { say('wmsg', e.message, 'err'); }
}

// ---------- Accès administrateur par code (1.1.0) ----------
// admin.json, publié avec l'appli, contient un lien d'administrateur chiffré (AES-GCM) avec une clé
// tirée du code (PBKDF2-SHA256). Sans le bon code, le fichier ne sert à rien.
const CODE_ITER = 600000, CODE_NAME = 'Accès par code';
async function codeKey(code, salt, iter) {
  const base = await crypto.subtle.importKey('raw', C.enc.encode(code.normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function useCode() {
  const code = $('code').value;
  if ($('user').value.trim().toLowerCase() !== 'admin') return say('cmsg', 'Identifiant ou mot de passe incorrect.', 'err');
  if (!code) return say('cmsg', 'Entre le mot de passe.', 'err');
  $('codeBtn').disabled = true; say('cmsg', 'Vérification…');
  try {
    let f;
    try {
      const r = await fetch('admin.json', { cache: 'no-store' });
      if (r.status === 404) throw new Error("La connexion n'est pas encore configurée.");
      f = await r.json();
    } catch (e) { throw e.message.startsWith('La connexion') ? e : new Error('Pas de réseau ? Réessaie.'); }
    let plain;
    try {
      const k = await codeKey(code, C.unb64url(f.s), f.i);
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: C.unb64url(f.n) }, k, C.unb64url(f.d));
    } catch (e) { throw new Error('Identifiant ou mot de passe incorrect.'); }
    const j = parseInvite('#j=' + C.b64url(new Uint8Array(plain)));
    localStorage.setItem(STORE, JSON.stringify(j));
    $('code').value = ''; say('cmsg', '');
    start(j);
  } catch (e) { say('cmsg', e.message, 'err'); }
  $('codeBtn').disabled = false;
}
// Espace administrateur : même code que la connexion (vérifié en ouvrant admin.json), une fois par visite
async function unlockAdmin() {
  const code = $('aCode').value;
  $('aBtn').disabled = true; say('amsg2', 'Vérification…');
  try {
    const f = await (await fetch('admin.json', { cache: 'no-store' })).json();
    try { await crypto.subtle.decrypt({ name: 'AES-GCM', iv: C.unb64url(f.n) }, await codeKey(code, C.unb64url(f.s), f.i), C.unb64url(f.d)); }
    catch (e) { throw new Error('Code incorrect.'); }
    sessionStorage.setItem('garage.admin', '1'); $('aCode').value = ''; say('amsg2', '');
    showAdmin();
  } catch (e) { say('amsg2', e.message.startsWith('Code') ? e.message : 'Pas de réseau ? Réessaie.', 'err'); }
  $('aBtn').disabled = false;
}
function showAdmin() {
  const ok = sessionStorage.getItem('garage.admin') === '1';
  $('aLock').hidden = ok; $('aBody').hidden = !ok;
  if (ok) { loadFingers(); loadAngles(); loadContacts(); }
}

// ---------- Angles du servo (1.3.0, serrure 1.11.0) ----------
async function loadAngles() {
  try { const r = await send('angles'); $('sMin').value = r.min; $('sMax').value = r.max; $('sMv').value = r.moveMs; $('sMin').max = $('sMax').max = r.limit; say('smsg', ''); }
  catch (e) { say('smsg', /inconnue/.test(e.message) ? 'Mets la serrure à jour pour régler les angles ici.' : e.message, 'err'); }
}
async function testAngle(id) {
  const a = parseInt($(id).value, 10);
  if (isNaN(a)) return say('smsg', 'Indique un angle.', 'err');
  say('smsg', 'Le servo va à ' + a + '°…');
  try { await send('testangle', [a]); say('smsg', 'Servo à ' + a + '°.', 'good'); } catch (e) { say('smsg', e.message, 'err'); }
}
async function saveAngles() {
  const mn = parseInt($('sMin').value, 10), mx = parseInt($('sMax').value, 10), mv = parseInt($('sMv').value, 10);
  if (isNaN(mn) || isNaN(mx)) return say('smsg', 'Indique les deux angles.', 'err');
  $('sSave').disabled = true;
  try { await send('setangles', [mn, mx, isNaN(mv) ? '' : mv]); say('smsg', 'Angles enregistrés.', 'good'); } catch (e) { say('smsg', e.message, 'err'); }
  $('sSave').disabled = false;
}

// ---------- Empreintes (administrateurs, 1.2.0) ----------
let enrollTimer = null;
// 1.2.1 : empreintes regroupées par prénom (une personne peut avoir plusieurs doigts)
async function loadFingers() {
  try {
    const list = (await send('fingers')).fingers, people = new Map();
    for (const f of list) { const k = f.name || ('Empreinte n° ' + f.id); if (!people.has(k)) people.set(k, []); people.get(k).push(f); }
    const ul = $('fl'); ul.replaceChildren();
    if (!list.length) { const li = document.createElement('li'); li.className = 'mute'; li.textContent = 'Aucune empreinte'; ul.append(li); }
    for (const [name, fs] of people) {
      const li = document.createElement('li'), d = document.createElement('div'), b = document.createElement('b'), m = document.createElement('span'), acts = document.createElement('div');
      b.textContent = name; m.className = 'mute'; m.textContent = fs.length + (fs.length > 1 ? ' doigts' : ' doigt');
      d.append(b, m);
      const add = document.createElement('button'); add.textContent = '+ doigt'; add.onclick = () => { $('fName').value = name; enrollFinger(); };
      acts.append(add);
      fs.forEach((f, i) => { const x = document.createElement('button'); x.className = 'text'; x.textContent = fs.length > 1 ? 'Suppr. ' + (i + 1) : 'Supprimer'; x.onclick = () => delFinger(f, name, fs.length > 1 ? i + 1 : 0); acts.append(x); });
      acts.style.cssText = 'display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end';
      li.append(d, acts); ul.append(li);
    }
  } catch (e) { say('fmsg', e.message, 'err'); }
}
async function delFinger(f, name, n) {
  if (!confirm('Supprimer ' + (n ? 'le doigt ' + n + ' de ' : 'l\'empreinte de ') + name + ' ?')) return;
  try { await send('fdel', [f.id]); say('fmsg', 'Empreinte supprimée.', 'good'); loadFingers(); }
  catch (e) { say('fmsg', e.message, 'err'); }
}
const ENROLL = { wait_first: 'Pose le doigt sur le capteur du garage…', remove_finger: 'Retire le doigt…', wait_second: 'Repose le même doigt…' };
async function enrollFinger() {
  const name = $('fName').value.replace(/\|/g, ' ').trim();
  if (!name) return say('fmsg', 'Indique un prénom.', 'err');
  $('fBtn').disabled = true;
  try {
    await send('fenroll', [name]);
    $('fCancel').hidden = false; say('fmsg', ENROLL.wait_first);
    clearInterval(enrollTimer);
    enrollTimer = setInterval(async () => {
      try {
        const r = await send('fstate');
        if (r.state === 'done') { stopEnroll(); $('fName').value = ''; say('fmsg', 'Empreinte de ' + name + ' enregistrée.', 'good'); loadFingers(); }
        else if (r.state === 'failed' || r.state === 'idle') { stopEnroll(); say('fmsg', r.message || 'Enregistrement arrêté. Réessaie.', 'err'); }
        else say('fmsg', r.message || ENROLL[r.state] || '…');
      } catch (e) { /* on réessaie à la prochaine seconde */ }
    }, 1200);
  } catch (e) { say('fmsg', e.message, 'err'); $('fBtn').disabled = false; }
}
function stopEnroll() { clearInterval(enrollTimer); enrollTimer = null; $('fCancel').hidden = true; $('fBtn').disabled = false; }
async function cancelEnroll() { stopEnroll(); try { await send('fcancel'); } catch (e) {} say('fmsg', 'Annulé.'); }

// ---------- Connexion MQTT ----------
const topic = s => 'garage/' + acc.g + '/' + s;

async function start(j) {
  acc = j;
  key = await C.hmacKey(C.unhex(acc.k));
  state = null; removed = false; lastStateT = 0;
  $('vWelcome').hidden = true; $('vApp').hidden = false; $('nav').hidden = false;
  $('hello').textContent = 'Bonjour ' + acc.n;
  setRole(acc.r || 0);
  show('pPorte');
  if (client) client.end(true);
  client = mqtt.connect(acc.w, {
    username: acc.u, password: acc.p, clean: true, reconnectPeriod: 3000, connectTimeout: 10000,
    queueQoSZero: false,  // 1.0.1 : une commande n'est jamais mise de côté puis renvoyée plus tard
    clientId: 'app-' + acc.c + '-' + C.hex(crypto.getRandomValues(new Uint8Array(4))),
  });
  client.on('connect', () => {
    brokerOk = true; drawNet();
    client.subscribe([topic('st'), topic('s/' + acc.c), topic('r/' + acc.c)], { qos: 1 });
  });
  client.on('close', () => { brokerOk = false; drawNet(); });
  client.on('offline', () => { brokerOk = false; drawNet(); });
  client.on('error', e => { brokerOk = false; drawNet(/not authorized|bad user/i.test(e.message) ? 'Identifiant du serveur refusé' : null); });
  client.on('message', onMessage);
}

async function onMessage(t, payload) {
  const text = new TextDecoder().decode(payload);
  if (t === topic('st')) {
    try { online = !!JSON.parse(text).on; } catch (e) { online = null; }
    return drawNet(), drawState();
  }
  if (t === topic('s/' + acc.c)) {
    if (!text) { removed = true; return drawState(); }  // contact supprimé
    const plain = await C.open(key, text);
    let s = null;
    try { s = plain && JSON.parse(plain); } catch (e) {}
    // Illisible : clé changée par l'administrateur, ou message abîmé. On demande à la serrure.
    if (!s) return checkAccess();
    return useState(s);
  }
  if (t === topic('r/' + acc.c)) {
    const plain = await C.open(key, text);
    if (!plain) return;
    let r; try { r = JSON.parse(plain); } catch (e) { return; }
    const p = pending.get(r.n);
    if (p) { pending.delete(r.n); clearTimeout(p.timer); r.ok ? p.resolve(r) : p.reject(new Error(r.error || 'Refusé')); }
  }
}

async function send(action, args = [], prep) {
  if (!client || !client.connected) throw new Error("Pas de connexion Internet au serveur.");
  if (online === false) throw new Error('La serrure est hors ligne (courant ou Wi-Fi coupé ?).');
  const nonce = C.hex(crypto.getRandomValues(new Uint8Array(8)));
  if (prep) args = await prep(nonce, args);
  const { msg } = await C.command(key, acc.c, action, args, Math.floor(Date.now() / 1000), nonce);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(nonce); reject(new Error("La serrure n'a pas répondu. Ton accès a peut-être été changé.")); }, 9000);
    pending.set(nonce, { resolve, reject, timer });
    // QoS 0 : si la serrure ne répond pas à temps, la commande n'est pas renvoyée plus tard
    client.publish(topic('cmd'), msg, { qos: 0 });
  });
}

// État reçu : on ignore un état plus ancien que celui déjà affiché (1.0.1)
function useState(s) {
  if (s.t && s.t < lastStateT) return;
  if (s.t) lastStateT = s.t;
  removed = false; state = s;
  if (state.me) setRole(state.me.role);
  drawState();
}

// Message d'état illisible : si la serrure répond encore à notre clé, l'accès est intact.
// Elle ne répond pas du tout à une clé retirée ou changée.
async function checkAccess() {
  if (checking) return;
  checking = true;
  try { const r = await send('state'); if (r.state) useState(r.state); }
  catch (e) { if (/pas répondu/.test(e.message)) { removed = true; drawState(); } }
  checking = false;
}

// ---------- Affichage ----------
function drawNet(err) {
  const ok = brokerOk && online === true;
  $('dot').className = 'dot' + (ok ? ' ok' : brokerOk && online === false ? ' bad' : '');
  $('netT').textContent = err || (!brokerOk ? 'Connexion…' : online === false ? 'Serrure hors ligne' : online ? 'En ligne' : 'Recherche de la serrure…');
  drawButtons();
}

function setRole(r) {
  $('nHist').hidden = r < 1; $('nAdmin').hidden = r < 2;
}

function drawButtons() {
  const can = brokerOk && online && state && !state.moving && state.me && state.me.allowed && !removed;
  $('bU').disabled = $('bL').disabled = !can;
}

function when(epoch) {
  if (!epoch) return '';
  const d = new Date(epoch * 1000), n = new Date(), y = new Date(n - 864e5);
  const h = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  return (d.toDateString() === n.toDateString() ? "aujourd'hui" : d.toDateString() === y.toDateString() ? 'hier' : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })) + ' ' + h;
}
const hm = m => String(Math.floor(m / 60)).padStart(2, '0') + 'h' + String(m % 60).padStart(2, '0');
const dateFr = e => new Date(e * 1000).toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

function rulesText(c) {
  if (c.role === 2) return 'Administrateur : à toute heure.';
  const parts = [];
  parts.push(c.days === 127 ? 'Tous les jours' : DAYS.filter((_, i) => c.days & (1 << i)).join(', '));
  parts.push(c.from === c.to ? 'toute la journée' : 'de ' + hm(c.from) + ' à ' + hm(c.to));
  let s = parts.join(', ');
  if (c.vfrom) s += ', à partir du ' + dateFr(c.vfrom);
  if (c.vuntil) s += ", jusqu'au " + dateFr(c.vuntil - 1);
  return s + '.';
}

function drawState() {
  const L = $('lock');
  if (removed) {
    $('st').textContent = 'Accès retiré';
    $('stSub').textContent = "L'administrateur a retiré ou changé ton accès. Demande-lui un nouveau lien.";
    L.classList.remove('open'); drawButtons(); return;
  }
  if (!state) { drawButtons(); return; }
  const target = state.moving ? state.target : state.locked;
  L.classList.toggle('open', !target);
  $('st').textContent = state.moving ? (state.target ? 'Fermeture…' : 'Ouverture…') : state.locked ? 'Fermé' : 'Ouvert';
  $('stSub').textContent = online === false ? 'Dernier état connu, serrure hors ligne' : 'Mis à jour ' + when(state.t);
  const me = state.me;
  $('myRules').hidden = me.allowed; $('myRules').textContent = me.allowed ? '' : 'Pas maintenant : ' + (me.why || 'non autorisé') + '.';
  if (state.last) {
    $('lastS').hidden = false;
    $('lastN').textContent = state.last.name || 'Entrée sans prénom';
    $('lastT').textContent = when(state.last.time) + ', ' + (SRC[state.last.source] || '');
  } else $('lastS').hidden = true;
  const e = state.ev && state.ev[state.ev.length - 1];
  const fresh = e && (e.type === 'unknown' || e.type === 'lockout') && e.time && Date.now() / 1000 - e.time < 600;
  $('refused').hidden = !fresh;
  if (fresh) $('refusedT').textContent = (e.type === 'lockout' ? 'Trop d\'essais, capteur bloqué 30 s. ' : 'Quelqu\'un a essayé un doigt inconnu. ') + when(e.time) + '. Tu peux ouvrir à distance si tu le connais.';
  drawButtons();
}

async function act(a) {
  say('amsg', a === 'unlock' ? 'Ouverture demandée…' : 'Fermeture demandée…');
  $('bU').disabled = $('bL').disabled = true;
  const who = $('who').value.replace(/\|/g, ' ').trim().slice(0, 32);
  try { await send(a, who ? [who] : []); if (a === 'unlock') $('who').value = ''; say('amsg', a === 'unlock' ? 'Ouverture lancée.' : 'Fermeture lancée.', 'good'); setTimeout(() => say('amsg', ''), 4000); }
  catch (e) { say('amsg', e.message, 'err'); }
  drawButtons();
}

// ---------- Historique ----------
const SRC = { finger: 'par empreinte', app: 'depuis la page', remote: 'à distance', system: '' };
const LBL = { unlock: 'Ouverture', lock: 'Fermeture', unknown: 'Doigt refusé', lockout: 'Capteur bloqué', enrolled: 'Empreinte ajoutée', deleted: 'Empreinte supprimée', boot: 'Démarrage de la serrure' };
async function loadEvents() {
  try {
    const r = await send('events', [0]);
    const ul = $('ev'); ul.replaceChildren();
    const list = r.events.slice().reverse();
    if (!list.length) { const li = document.createElement('li'); li.className = 'mute'; li.textContent = 'Aucun événement'; ul.append(li); }
    for (const e of list) {
      const li = document.createElement('li'), d = document.createElement('div'), b = document.createElement('b'), m = document.createElement('span'), t = document.createElement('time');
      const who = (e.type === 'unlock' || e.type === 'lock') && e.name;
      b.textContent = who || LBL[e.type] || e.type;
      m.className = 'mute'; m.textContent = who ? LBL[e.type] + ' ' + SRC[e.source] : (e.type === 'enrolled' || e.type === 'deleted') ? e.name : SRC[e.source] || '';
      if (e.type === 'unknown' || e.type === 'lockout') li.className = 'bad';
      t.textContent = when(e.time); d.append(b, m); li.append(d, t); ul.append(li);
    }
  } catch (e) { const li = document.createElement('li'); li.className = 'mute'; li.textContent = e.message; $('ev').replaceChildren(li); }
}

// ---------- Contacts (administrateurs) ----------
let contacts = [];
async function loadContacts() {
  say('clmsg', '');
  try {
    contacts = (await send('contacts')).contacts;
    const ul = $('cl'); ul.replaceChildren();
    for (const c of contacts) {
      const li = document.createElement('li'), d = document.createElement('div'), b = document.createElement('b'), m = document.createElement('span'), t = document.createElement('time');
      li.className = 'c'; li.tabIndex = 0; li.onclick = li.onkeydown = ev => { if (!ev.key || ev.key === 'Enter') editContact(c); };
      b.textContent = c.name + (c.id === acc.c ? ' (toi)' : '');
      m.className = 'mute'; m.textContent = ROLES[c.role] + (c.enabled ? '' : ' · suspendu') + (c.allowed ? '' : ' · ' + (c.why || ''));
      t.textContent = c.lastUse ? when(c.lastUse) : 'jamais';
      d.append(b, m); li.append(d, t); ul.append(li);
    }
  } catch (e) { say('clmsg', e.message, 'err'); }
}

function buildDays(mask) {
  const box = $('eDays'); box.replaceChildren();
  DAYS.forEach((n, i) => {
    const l = document.createElement('label'), x = document.createElement('input'), s = document.createElement('span');
    x.type = 'checkbox'; x.value = i; x.checked = !!(mask & (1 << i)); s.textContent = n; l.append(x, s); box.append(l);
  });
}
const toTime = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const fromTime = v => { const [h, m] = (v || '0:0').split(':').map(Number); return h * 60 + m; };
const toDate = e => { if (!e) return ''; const d = new Date(e * 1000); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const fromDate = (v, plusDay) => { if (!v) return 0; const [y, m, d] = v.split('-').map(Number); return Math.floor(new Date(y, m - 1, d + (plusDay ? 1 : 0)).getTime() / 1000); };

function editContact(c) {
  editing = c;
  $('eTitle').textContent = c ? c.name : 'Nouvelle personne';
  $('eName').value = c ? c.name : '';
  $('eRole').value = c && c.role === 2 ? 2 : 0;
  buildDays(c ? c.days : 127);
  const allDay = !c || c.from === c.to;
  $('eAllDay').checked = allDay; $('eHours').hidden = allDay;
  $('eFrom').value = c && !allDay ? toTime(c.from) : '08:00';
  $('eTo').value = c && !allDay ? toTime(c.to) : '20:00';
  $('eVF').value = c ? toDate(c.vfrom) : '';
  $('eVU').value = c && c.vuntil ? toDate(c.vuntil - 1) : '';  // - 1 s : juste avant minuit, même un jour de changement d'heure
  $('eEnabled').checked = c ? c.enabled : true;
  $('eEnBox').hidden = !c; $('eMore').hidden = !c;
  $('eSave').textContent = c ? 'Enregistrer' : 'Créer et obtenir le lien';
  roleChanged(); say('emsg', ''); show('pEdit');
}
function roleChanged() {}

function readForm() {
  const days = [...$('eDays').querySelectorAll('input')].reduce((m, x) => x.checked ? m | (1 << x.value) : m, 0);
  const allDay = $('eAllDay').checked;
  return {
    name: $('eName').value.trim(), role: +$('eRole').value, days,
    from: allDay ? 0 : fromTime($('eFrom').value), to: allDay ? 0 : fromTime($('eTo').value),
    vfrom: fromDate($('eVF').value), vuntil: fromDate($('eVU').value, true), enabled: $('eEnabled').checked,
  };
}

async function saveContact() {
  const f = readForm();
  if (!f.name) return say('emsg', 'Indique un prénom.', 'err');
  // 1.2.0 : pas de jours ni d'heures, une personne peut ouvrir à tout moment
  const rules = [f.name.replace(/\|/g, ' '), f.role, 127, 0, 0, 0, 0];
  $('eSave').disabled = true; say('emsg', 'Envoi à la serrure…');
  try {
    if (editing) {
      await send('edit', [editing.id, ...rules, f.enabled ? 1 : 0]);
      show('pAdmin');
    } else {
      const newKey = crypto.getRandomValues(new Uint8Array(16));
      const r = await send('add', rules, async (nonce, a) => [...a, await C.maskKey(key, nonce, newKey)]);
      showInvite({ v: 1, w: acc.w, u: acc.u, p: acc.p, g: acc.g, c: r.id, k: C.hex(newKey), n: f.name, r: f.role });
    }
  } catch (e) { say('emsg', e.message, 'err'); }
  $('eSave').disabled = false;
}

async function relink() {
  const c = editing;
  if (!confirm('Créer un nouveau lien pour ' + c.name + ' ? Son ancien lien et son appli actuelle ne marcheront plus.')) return;
  try {
    const newKey = crypto.getRandomValues(new Uint8Array(16));
    await send('rekey', [c.id], async (nonce, a) => [...a, await C.maskKey(key, nonce, newKey)]);
    const j = { v: 1, w: acc.w, u: acc.u, p: acc.p, g: acc.g, c: c.id, k: C.hex(newKey), n: c.name, r: c.role };
    if (c.id === acc.c) { localStorage.setItem(STORE, JSON.stringify(j)); await start(j); }
    showInvite(j);
  } catch (e) { say('emsg', e.message, 'err'); }
}

async function delContact() {
  const c = editing;
  if (!confirm('Supprimer ' + c.name + ' ? Son appli ne pourra plus ouvrir le garage.')) return;
  try { await send('del', [c.id]); show('pAdmin'); } catch (e) { say('emsg', e.message, 'err'); }
}

function showInvite(j) {
  lastInvite = inviteLink(j);
  $('iName').textContent = j.n; $('iLink').value = lastInvite; say('imsg', '');
  try { const q = qrcode(0, 'L'); q.addData(lastInvite); q.make(); $('qr').innerHTML = q.createSvgTag(4, 8); } catch (e) { $('qr').textContent = ''; }
  $('iShare').hidden = !navigator.share;
  show('pInvite');
}
async function shareLink() { try { await navigator.share({ title: 'Accès au garage', text: 'Ton accès au garage (ouvre le lien sur ton téléphone) :', url: lastInvite }); } catch (e) {} }
async function copyLink() {
  try { await navigator.clipboard.writeText(lastInvite); say('imsg', 'Lien copié.', 'good'); }
  catch (e) { $('iLink').select(); document.execCommand('copy'); say('imsg', 'Lien copié.', 'good'); }
}

function forget() {
  if (!confirm("Retirer l'accès de cet appareil ? Il faudra rouvrir le lien d'invitation.")) return;
  localStorage.removeItem(STORE); if (client) client.end(true);
  location.replace(location.pathname);
}

// ---------- Navigation ----------
function show(p) {
  for (const id of ['pPorte', 'pHist', 'pAdmin', 'pEdit', 'pInvite']) $(id).hidden = id !== p;
  const tab = p === 'pEdit' || p === 'pInvite' ? 'pAdmin' : p;
  document.querySelectorAll('nav a').forEach(a => a.dataset.p === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  if (p === 'pHist') loadEvents();
  if (p === 'pAdmin') showAdmin();
  window.scrollTo(0, 0);
}
document.querySelectorAll('nav a').forEach(a => a.addEventListener('click', ev => { ev.preventDefault(); show(a.dataset.p); }));
$('eRole').addEventListener('change', roleChanged);
setInterval(() => { if (state) drawState(); }, 30000);

// ---------- Démarrage ----------
(function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  let j = null;
  if (location.hash.startsWith('#j=')) {
    try {
      j = parseInvite(location.hash);
      let old = null; try { old = JSON.parse(localStorage.getItem(STORE)); } catch (e) {}
      // Un ancien lien (favori, icône) ne remplace pas en silence l'accès enregistré
      if (old && old.k !== j.k && !confirm("Remplacer l'accès enregistré sur cet appareil par celui de ce lien ?")) j = null;
      if (j) localStorage.setItem(STORE, JSON.stringify(j));
    }
    catch (e) { say('wmsg', e.message, 'err'); }
    // Le lien contient la clé : on le retire de l'adresse (historique, icône d'accueil)
    history.replaceState(null, '', location.pathname + location.search);
  }
  if (!j) try { j = JSON.parse(localStorage.getItem(STORE)); } catch (e) {}
  if (j) start(j); else $('vWelcome').hidden = false;
})();
