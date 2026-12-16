// Station d'accueil vocal (étape 3).
// Sur un téléphone ou une tablette fixé au garage : écoute la serrure via le serveur MQTT,
// dit « Bonjour + prénom » dès un déverrouillage, puis converse avec Claude (10 min max).
// La station ne fait que lire l'état chiffré de la serrure : elle n'envoie aucune commande.
'use strict';
const ACCUEIL_VERSION = '1.0.0';
const C = window.GarageCrypto;
const $ = id => document.getElementById(id);
const STORE_ACC = 'garage.accueil.acces', STORE_CFG = 'garage.accueil.reglages';
const MODEL = 'claude-opus-5-5';
const PRICE_IN = 4 / 1e6, PRICE_OUT = 20 / 1e6, PRICE_CACHE = 0.2 / 1e6;  // $ par jeton (Claude Opus 5.5)
const LISTEN_MS = 30000;     // attente d'une réponse avant de relancer
const MAX_SILENCES = 3;      // relances sans réponse avant de clore
const END_TAG = '[FIN]';     // Claude l'ajoute quand la conversation doit s'arrêter
const DEFAULTS = { apiKey: '', voice: '', rate: 1, maxMin: 10, tu: true, srcFinger: true, srcRemote: true, extra: '' };

let acc = null, key = null, client = null, online = null, brokerOk = false;
let cfg = { ...DEFAULTS }, baseline = null, conv = null, wakeLock = null, claude = null, lastLog = [];

function say(id, t, kind) { $(id).textContent = t || ''; $(id).className = 'msg' + (kind ? ' ' + kind : ''); }

// ---------- Réglages ----------
function parseInvite(text) {
  const m = String(text).match(/#j=([A-Za-z0-9_-]+)/);
  if (!m) throw new Error("Ce n'est pas un lien de la serrure.");
  const j = JSON.parse(C.dec.decode(C.unb64url(m[1])));
  if (j.v !== 1 || !j.w || !j.g || !j.c || !/^[0-9a-f]{32}$/.test(j.k)) throw new Error('Lien incomplet ou abîmé.');
  return j;
}
function loadCfg() {
  try { cfg = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(STORE_CFG) || '{}') }; } catch (e) { cfg = { ...DEFAULTS }; }
  try { acc = JSON.parse(localStorage.getItem(STORE_ACC)); } catch (e) { acc = null; }
}
function fillForm() {
  $('apiKey').value = cfg.apiKey; $('rate').value = cfg.rate; $('maxMin').value = cfg.maxMin;
  $('tu').checked = cfg.tu; $('srcFinger').checked = cfg.srcFinger; $('srcRemote').checked = cfg.srcRemote; $('extra').value = cfg.extra;
  $('paste').value = ''; $('accInfo').textContent = acc ? 'Lien enregistré : ' + acc.n + ' (n° ' + acc.c + ').' : 'Aucun lien enregistré.';
  fillVoices();
}
function readForm() {
  const pasted = $('paste').value.trim();
  if (pasted) { acc = parseInvite(pasted); localStorage.setItem(STORE_ACC, JSON.stringify(acc)); }
  if (!acc) throw new Error('Colle le lien de la station (étape 1).');
  const k = $('apiKey').value.trim();
  if (!/^sk-ant-/.test(k)) throw new Error('La clé API doit commencer par sk-ant- (étape 2).');
  cfg = {
    apiKey: k, voice: $('voice').value, rate: +$('rate').value || 1,
    maxMin: Math.min(30, Math.max(2, Math.round(+$('maxMin').value || 10))),
    tu: $('tu').checked, srcFinger: $('srcFinger').checked, srcRemote: $('srcRemote').checked, extra: $('extra').value.trim().slice(0, 1500),
  };
  localStorage.setItem(STORE_CFG, JSON.stringify(cfg));
}
function openSetup() { endConversation('réglages'); $('vRun').hidden = true; $('vTap').hidden = true; $('vSetup').hidden = false; fillForm(); }
function saveAndStart() {
  try { readForm(); } catch (e) { return say('smsg', e.message, 'err'); }
  run();
}

// ---------- Voix (synthèse du navigateur) ----------
const synth = window.speechSynthesis;
function frVoices() { return synth ? synth.getVoices().filter(v => /^fr/i.test(v.lang)) : []; }
function fillVoices() {
  const sel = $('voice'), list = frVoices();
  sel.replaceChildren();
  if (!list.length) { const o = document.createElement('option'); o.value = ''; o.textContent = 'Voix française par défaut'; sel.append(o); return; }
  for (const v of list) { const o = document.createElement('option'); o.value = v.name; o.textContent = v.name + (v.localService ? '' : ' (en ligne)'); sel.append(o); }
  if (cfg.voice && list.some(v => v.name === cfg.voice)) sel.value = cfg.voice;
}
if (synth) synth.onvoiceschanged = () => { if (!$('vSetup').hidden) fillVoices(); };

// Nettoie le texte avant de le lire (pas de mise en forme ni d'emoji à voix haute)
function speakable(t) {
  return t.replace(/\[FIN\]/g, '').replace(/[*_#`>~|]/g, '').replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim();
}
function speak(text) {
  text = speakable(text);
  if (!text || !synth) return Promise.resolve();
  return new Promise(resolve => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR'; u.rate = cfg.rate || 1;
    const v = frVoices().find(x => x.name === cfg.voice) || frVoices()[0];
    if (v) u.voice = v;
    let done = false;
    const finish = () => { if (!done) { done = true; clearTimeout(guard); resolve(); } };
    const guard = setTimeout(finish, 4000 + text.length * 120);  // filet si le navigateur oublie « end »
    u.onend = u.onerror = finish;
    synth.speak(u);
  });
}
function stopSpeaking() { if (synth) synth.cancel(); }
async function testVoice() {
  cfg.voice = $('voice').value; cfg.rate = +$('rate').value || 1;
  say('smsg', 'Écoute…'); await speak('Bonjour ! Je suis la voix du garage. Bienvenue à la maison.'); say('smsg', '');
}

// ---------- Micro (reconnaissance vocale du navigateur) ----------
const Recog = window.SpeechRecognition || window.webkitSpeechRecognition;
let recog = null, cancelListen = null;
// Écoute une phrase. Renvoie le texte entendu, ou '' si personne n'a parlé avant la fin du délai.
function listen(ms) {
  if (!Recog) return Promise.reject(new Error("Ce navigateur ne sait pas écouter : utilise Chrome sur Android."));
  const deadline = Date.now() + ms;
  return new Promise((resolve, reject) => {
    let finished = false, heard = '';
    const finish = (v, err) => { if (finished) return; finished = true; cancelListen = null; clearTimeout(timer); try { recog && recog.abort(); } catch (e) {} recog = null; err ? reject(err) : resolve(v); };
    cancelListen = () => finish('');
    const timer = setTimeout(() => finish(''), ms);
    const once = () => {
      if (finished) return;
      if (Date.now() >= deadline) return finish('');
      const r = new Recog();
      recog = r;
      r.lang = 'fr-FR'; r.interimResults = true; r.continuous = false; r.maxAlternatives = 1;
      r.onresult = ev => {
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) heard += t; else interim += t;
        }
        $('heard').textContent = (heard + ' ' + interim).trim();
      };
      r.onerror = ev => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') finish('', new Error('Micro refusé : autorise le micro pour cette page dans Chrome.'));
      };
      r.onend = () => {
        if (finished) return;
        if (heard.trim()) return finish(heard.trim());
        setTimeout(once, 150);  // silence : Chrome coupe au bout de quelques secondes, on relance
      };
      try { r.start(); } catch (e) { setTimeout(once, 300); }
    };
    once();
  });
}
function stopListening() { if (cancelListen) cancelListen(); }
async function testMic() {
  say('smsg', 'Parle maintenant…');
  try { const t = await listen(8000); say('smsg', t ? 'Entendu : « ' + t + ' »' : "Rien entendu. Vérifie que le micro est autorisé.", t ? 'good' : 'err'); }
  catch (e) { say('smsg', e.message, 'err'); }
}

// ---------- Connexion à la serrure (lecture seule) ----------
const topic = s => 'garage/' + acc.g + '/' + s;
function drawNet(err) {
  const ok = brokerOk && online === true;
  $('dot').className = 'dot' + (ok ? ' ok' : brokerOk && online === false ? ' bad' : '');
  $('netT').textContent = err || (!brokerOk ? 'Connexion…' : online === false ? 'Serrure hors ligne' : online ? 'Serrure en ligne' : 'Recherche de la serrure…');
}
async function connect() {
  key = await C.hmacKey(C.unhex(acc.k));
  baseline = null;
  if (client) client.end(true);
  client = mqtt.connect(acc.w, {
    username: acc.u, password: acc.p, clean: true, reconnectPeriod: 3000, connectTimeout: 10000,
    clientId: 'accueil-' + acc.c + '-' + C.hex(crypto.getRandomValues(new Uint8Array(4))),
  });
  client.on('connect', () => { brokerOk = true; drawNet(); client.subscribe([topic('st'), topic('s/' + acc.c)], { qos: 1 }); });
  client.on('close', () => { brokerOk = false; drawNet(); });
  client.on('offline', () => { brokerOk = false; drawNet(); });
  client.on('error', e => { brokerOk = false; drawNet(/not authorized|bad user/i.test(e.message) ? 'Identifiant du serveur refusé' : null); });
  client.on('message', onMessage);
}
async function onMessage(t, payload) {
  const text = new TextDecoder().decode(payload);
  if (t === topic('st')) { try { online = !!JSON.parse(text).on; } catch (e) { online = null; } return drawNet(); }
  if (t !== topic('s/' + acc.c)) return;
  const plain = text && await C.open(key, text);
  if (!plain) return say('rmsg', "Le lien de la station n'est plus valable : crée-en un nouveau dans l'appli.", 'err');
  onState(JSON.parse(plain));
}

// Repère les nouveaux événements dans l'état publié par la serrure
function onState(s) {
  if (typeof s.seq !== 'number') return say('rmsg', "Ce lien ne reçoit pas les arrivées (rôle Invité). Utilise le bouton « Station d'accueil vocal » de l'appli.", 'err');
  say('rmsg', '');
  if (!baseline) { baseline = s.seq; return; }  // premier état : ce qui est déjà arrivé ne compte pas
  if (s.seq <= baseline) { if (s.seq < baseline) baseline = s.seq; return; }  // serrure redémarrée
  baseline = s.seq;
  const e = s.ev && s.ev[s.ev.length - 1];
  if (!e || e.seq !== s.seq) return;
  const recent = !e.time || Math.abs(Date.now() / 1000 - e.time) < 180;
  if (!recent) return;
  if (e.type === 'unlock') {
    const fromFinger = e.source === 'finger';
    if (fromFinger ? !cfg.srcFinger : !cfg.srcRemote) return;
    const name = (e.name || '').trim();
    if (conv) return conv.arrivals.push(name);  // quelqu'un d'autre arrive pendant la conversation
    startConversation(name, fromFinger ? 'finger' : e.source === 'remote' ? 'remote' : 'app');
  } else if (e.type === 'lock' && conv) {
    endConversation('fermeture', (e.name || conv.name));
  }
}

// ---------- Conversation avec Claude ----------
function systemPrompt() {
  const tu = cfg.tu ? 'Tutoie la personne.' : 'Vouvoie la personne.';
  return [
    "Tu es la voix d'accueil du garage d'une maison familiale, en France. La personne qui vient d'entrer t'entend par un haut-parleur et te répond à voix haute ; ses paroles te parviennent par une transcription automatique, parfois imparfaite.",
    "Ton rôle : l'accueillir chaleureusement, lancer un sujet de conversation de bienvenue (sa journée, ce qu'elle vient faire, un projet, la saison…) et discuter naturellement avec elle.",
    'Règles de parole : réponds toujours en français, en une à trois phrases courtes (40 mots au plus), comme à l\'oral. Pas de liste, pas de titre, pas d\'emoji, pas de mise en forme, pas d\'abréviation difficile à prononcer. Pose une seule question à la fois. ' + tu,
    "Tu ne commandes ni la porte ni la serrure. Si on te demande d'ouvrir ou de fermer, explique qu'il faut l'empreinte ou l'appli Garage.",
    "Si la personne parle d'une urgence (blessure, feu, malaise), dis-lui d'appeler le 112 tout de suite.",
    "Les messages entre crochets viennent de la station, pas de la personne. Quand la conversation doit se terminer (la personne veut arrêter, s'en va, ou la station te le demande), dis au revoir en une phrase et termine ta réponse par " + END_TAG + '.',
    cfg.extra ? 'Ce que la famille veut que tu saches : ' + cfg.extra : '',
  ].filter(Boolean).join('\n\n');
}
function getClaude() {
  if (!claude || claude.apiKey !== cfg.apiKey) {
    // Clé gardée sur ce téléphone seulement ; la page ne la transmet qu'à l'API d'Anthropic.
    claude = new Anthropic({ apiKey: cfg.apiKey, dangerouslyAllowBrowser: true, maxRetries: 2, timeout: 60000 });
  }
  return claude;
}

function setPhase(kind, text) { $('orb').className = 'orb' + (kind ? ' ' + kind : ''); $('phase').textContent = text; }
function logLine(who, text, cls) {
  if (!lastLog.length) $('log').replaceChildren();
  lastLog.push({ who, text });
  const p = document.createElement('p'), b = document.createElement('b');
  if (cls) p.className = cls;
  b.textContent = who + ' : '; p.append(b, document.createTextNode(text)); $('log').append(p); $('log').scrollTop = 1e9;
}
const alive = id => !!conv && conv.id === id && !conv.stopped;  // conversation toujours en cours ?
function elapsedS() { return conv ? (Date.now() - conv.t0) / 1000 : 0; }
function drawTimer() {
  if (!conv) { $('timer').textContent = ''; return; }
  const left = Math.max(0, cfg.maxMin * 60 - elapsedS());
  $('timer').textContent = 'Temps restant ' + Math.floor(left / 60) + ':' + String(Math.floor(left % 60)).padStart(2, '0');
}
setInterval(drawTimer, 1000);

async function startConversation(name, how) {
  const id = Symbol('conv');
  conv = { id, name, t0: Date.now(), messages: [], warned: false, closing: false, arrivals: [], silences: 0, usage: { in: 0, out: 0, cache: 0 }, abort: null };
  lastLog = [];
  $('who').textContent = name || 'Bienvenue';
  $('bEnd').hidden = false; $('bTry').hidden = true; $('heard').textContent = '';
  keepAwake();
  const now = new Date();
  const when = now.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }) + ', ' + now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  // 1. Le bonjour tout de suite, sans attendre Internet. L'empreinte dit qui entre ;
  //    une ouverture à distance dit seulement qui a ouvert (peut-être pour quelqu'un d'autre).
  const sure = how === 'finger' || how === 'test';
  const hello = name && sure ? 'Bonjour ' + name + ' !' : 'Bonjour et bienvenue !';
  const who = !name ? "Quelqu'un vient d'entrer dans le garage (prénom inconnu : demande-le-lui gentiment)"
    : sure ? name + " vient d'entrer dans le garage (reconnu par son empreinte)"
    : 'La porte vient d\'être ouverte ' + (how === 'remote' ? "à distance depuis l'appli de " : 'depuis la page de la serrure par ') + name +
      ". C'est sans doute " + name + ", mais ce peut être quelqu'un que " + name + " a fait entrer : vérifie en le saluant (par exemple « C'est bien toi, " + name + " ? ») et utilise son prénom";
  setPhase('speak', 'Salut…'); logLine('Garage', hello, 'c');
  const thinking = claudeTurn(id, {
    role: 'user',
    content: '[Station] ' + who + ' (' + when + '). Tu lui as déjà dit « ' + hello + ' » à voix haute : ne répète pas ce bonjour. Souhaite-lui la bienvenue et lance un sujet de conversation. La conversation durera ' + cfg.maxMin + ' minutes au plus.',
  }, speak(hello));
  await thinking;
  conversationLoop(id);
}

// Un tour de Claude : envoie le message, lit la réponse phrase par phrase pendant qu'elle arrive.
async function claudeTurn(id, userMsg, before) {
  if (!alive(id)) return;
  conv.messages.push(userMsg);
  const left = cfg.maxMin * 60 - elapsedS();
  // Consignes de la station, en message système après celui de la personne (règles de l'API)
  const notes = [];
  if (!conv.warned && left <= 75) {
    conv.warned = true;
    notes.push("Il reste environ une minute. Annonce gentiment à la personne que tu vas bientôt devoir clore la conversation, et commence à conclure.");
  }
  if (left <= 0 && !conv.closing) {
    conv.closing = true;
    notes.push('Le temps est écoulé : conclus maintenant en une ou deux phrases chaleureuses et dis au revoir.');
  }
  if (conv.arrivals.length) {
    const who = conv.arrivals.splice(0).map(n => n || "quelqu'un").join(', ');
    notes.push(who + " vient aussi d'entrer dans le garage : salue cette personne par son prénom dans ta réponse.");
  }
  if (notes.length) conv.messages.push({ role: 'system', content: notes.join(' ') });
  setPhase('think', 'Je réfléchis…');
  let spoken = Promise.resolve(before), buf = '', all = '';
  const flush = force => {
    const re = force ? /^[\s\S]+$/ : /^[\s\S]*?[.!?…:;](?=\s)/;
    let m;
    while ((m = buf.match(re))) {
      const part = m[0]; buf = buf.slice(part.length);
      const said = speakable(part);
      if (said) spoken = spoken.then(() => { if (alive(id)) { setPhase('speak', ''); return speak(said); } });
      if (force) break;
    }
  };
  try {
    const stream = getClaude().beta.messages.stream({
      model: MODEL, max_tokens: 8000,
      system: systemPrompt(),
      messages: conv.messages,
      output_config: { effort: 'low' },       // conversation : réponses rapides
      cache_control: { type: 'ephemeral' },   // l'historique déjà envoyé coûte 20 fois moins
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                   // si Claude Opus 5.5 décline, un autre modèle reprend
    });
    conv.abort = () => stream.abort();
    stream.on('text', t => { buf += t; all += t; flush(false); });
    const msg = await stream.finalMessage();
    flush(true);
    if (!alive(id)) return;
    conv.abort = null;
    const u = msg.usage || {};
    conv.usage.in += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0); conv.usage.cache += u.cache_read_input_tokens || 0; conv.usage.out += u.output_tokens || 0;
    if (msg.stop_reason === 'refusal') {
      all = 'Parlons plutôt d\'autre chose.';
      spoken = spoken.then(() => speak(all));
      conv.messages.push({ role: 'assistant', content: all });
    } else {
      conv.messages.push({ role: 'assistant', content: msg.content });  // blocs complets, réflexion comprise
    }
    logLine('Garage', speakable(all), 'c');
    drawCost();
    await spoken;
    if (all.includes(END_TAG) || conv.closing) return finishConversation(id);
  } catch (e) {
    if (!alive(id)) return;  // conversation arrêtée pendant la réponse
    await spoken;
    const why = e instanceof Anthropic.AuthenticationError ? 'Clé API refusée : vérifie-la dans les réglages.'
      : e instanceof Anthropic.PermissionDeniedError ? "Clé API sans droit d'accès à ce modèle."
      : e instanceof Anthropic.RateLimitError ? 'Trop de demandes ou crédit épuisé chez Anthropic.'
      : e instanceof Anthropic.APIConnectionError ? "Pas d'accès à Internet."
      : e instanceof Anthropic.APIError ? 'Erreur de Claude (' + (e.status || '?') + ') : ' + e.message
      : e.message;
    say('rmsg', why, 'err');
    await speak("Désolé, je n'arrive pas à réfléchir pour le moment. Bonne journée !");
    finishConversation(id);
  }
}

async function conversationLoop(id) {
  while (alive(id)) {
    const left = cfg.maxMin * 60 - elapsedS();
    setPhase('listen', 'Je t\'écoute…'); $('heard').textContent = '';
    let heard;
    try { heard = await listen(Math.max(5000, Math.min(LISTEN_MS, left * 1000))); }
    catch (e) { say('rmsg', e.message, 'err'); return finishConversation(id); }
    if (!alive(id)) return;
    if (heard) { conv.silences = 0; logLine(conv.name || 'Visiteur', heard); await claudeTurn(id, { role: 'user', content: heard }); continue; }
    conv.silences++;
    if (elapsedS() >= cfg.maxMin * 60 || conv.silences >= MAX_SILENCES) {
      conv.closing = true;
      await claudeTurn(id, { role: 'user', content: '[Station] La personne ne répond plus. Dis-lui au revoir en une phrase.' });
    } else {
      await claudeTurn(id, { role: 'user', content: '[Station] La personne n\'a rien dit depuis ' + Math.round(LISTEN_MS / 1000) + ' secondes. Relance-la brièvement, ou propose un autre sujet.' });
    }
  }
}

// Arrêt demandé de l'extérieur (bouton, serrure refermée, réglages)
async function endConversation(why, name) {
  if (!conv) return;
  const id = conv.id;
  conv.closing = true; conv.stopped = true;
  if (conv.abort) conv.abort();
  stopListening(); stopSpeaking();
  if (why === 'fermeture') { const bye = 'Au revoir' + (name ? ' ' + name : '') + ', à bientôt !'; logLine('Garage', bye, 'c'); setPhase('speak', ''); await speak(bye); }
  finishConversation(id);
}
function finishConversation(id) {
  if (!conv || conv.id !== id) return;
  drawCost();
  conv = null;
  stopListening();
  $('who').textContent = 'En attente'; $('heard').textContent = ''; $('timer').textContent = '';
  $('bEnd').hidden = true; $('bTry').hidden = false;
  setPhase('', 'La station attend une arrivée.');
}
function drawCost() {
  if (!conv) return;
  const u = conv.usage, usd = u.in * PRICE_IN + u.out * PRICE_OUT + u.cache * PRICE_CACHE;
  $('cost').textContent = 'Coût estimé de cette conversation : ' + usd.toFixed(3).replace('.', ',') + ' $ (' + (u.in + u.cache + u.out) + ' jetons).';
}
function tryNow() {
  if (conv) return;
  const n = window.prompt('Prénom pour l\'essai :', acc && acc.n !== 'Accueil vocal' ? acc.n : '');
  if (n === null) return;
  startConversation(n.trim(), 'test');
}

// ---------- Démarrage ----------
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } } catch (e) {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('vRun').hidden) keepAwake(); });

async function run() {
  $('vSetup').hidden = true; $('vTap').hidden = true; $('vRun').hidden = false;
  try { if (synth) { synth.cancel(); synth.speak(Object.assign(new SpeechSynthesisUtterance(' '), { volume: 0 })); } } catch (e) {}  // débloque le son
  keepAwake();
  if (!Recog) say('rmsg', "Ce navigateur ne sait pas écouter : utilise Chrome sur Android.", 'err');
  await connect();
}

(function boot() {
  $('ver').textContent = 'Station d\'accueil ' + ACCUEIL_VERSION;
  loadCfg();
  if (location.hash.startsWith('#j=')) {
    try { acc = parseInvite(location.hash); localStorage.setItem(STORE_ACC, JSON.stringify(acc)); history.replaceState(null, '', location.pathname); }
    catch (e) { say('smsg', e.message, 'err'); }
  }
  if (acc && /^sk-ant-/.test(cfg.apiKey)) $('vTap').hidden = false;  // un appui reste nécessaire pour le son et le micro
  else { $('vSetup').hidden = false; fillForm(); }
})();
