// Signature des commandes et ouverture des messages de la serrure.
// Même format que firmware/serrure_garage/seal.cpp (voir l'en-tête de seal.h).
(function (g) {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder();
  const subtle = g.crypto.subtle;
  const hex = b => Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  const unhex = s => { if (!/^([0-9a-f]{2})*$/i.test(s)) throw new Error('hex'); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(2 * i, 2), 16); return o; };
  const cat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
  const b64 = b => g.btoa(String.fromCharCode(...b));
  const unb64 = s => Uint8Array.from(g.atob(s), c => c.charCodeAt(0));
  const b64url = b => { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return g.btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
  const unb64url = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '='; return unb64(s); };

  async function hmacKey(keyBytes) { return subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']); }
  async function hmac(k, data) { return new Uint8Array(await subtle.sign('HMAC', k, data)); }

  async function keystream(k, iv, n) {
    const out = new Uint8Array(n);
    for (let i = 0; i * 32 < n; i++) {
      const ctr = new Uint8Array([i >>> 24 & 255, i >>> 16 & 255, i >>> 8 & 255, i & 255]);
      const blk = await hmac(k, cat(enc.encode('E'), iv, ctr));
      out.set(blk.subarray(0, Math.min(32, n - i * 32)), i * 32);
    }
    return out;
  }

  // Commande signée : "1|contact|heure|nonce|action|args...|signature"
  async function command(k, contact, action, args = [], nowS = Math.floor(Date.now() / 1000), nonce) {
    nonce = nonce || hex(g.crypto.getRandomValues(new Uint8Array(8)));
    const body = ['1', contact, nowS, nonce, action, ...args.map(a => encodeURIComponent(String(a)))].join('|');
    return { nonce, msg: body + '|' + hex(await hmac(k, enc.encode(body))) };
  }

  // Ouvre "iv.chiffré.mac" ; renvoie null si le message n'est pas authentique.
  async function open(k, sealed) {
    const [ivH, ct, macH] = String(sealed).split('.');
    if (!ivH || !ct || !macH) return null;
    try {  // message abîmé (hex ou base64 invalide) : null aussi, jamais d'exception (1.0.1)
      const iv = unhex(ivH), mac = (await hmac(k, cat(enc.encode('M'), iv, enc.encode(ct)))).subarray(0, 16);
      if (hex(mac) !== macH.toLowerCase()) return null;
      const data = unb64(ct), ks = await keystream(k, iv, data.length);
      for (let i = 0; i < data.length; i++) data[i] ^= ks[i];
      return dec.decode(data);
    } catch (e) { return null; }
  }

  async function seal(k, plain, iv) {  // (tests : la carte chiffre, l'appli ne fait qu'ouvrir)
    iv = iv || g.crypto.getRandomValues(new Uint8Array(8));
    const data = enc.encode(plain), ks = await keystream(k, iv, data.length);
    for (let i = 0; i < data.length; i++) data[i] ^= ks[i];
    const ct = b64(data);
    return hex(iv) + '.' + ct + '.' + hex((await hmac(k, cat(enc.encode('M'), iv, enc.encode(ct)))).subarray(0, 16));
  }

  // Clé d'un nouveau contact, masquée avec la clé de l'administrateur et le nonce de la commande
  async function maskKey(adminK, nonce, newKey) {
    const m = await hmac(adminK, enc.encode('K' + nonce));
    return hex(newKey.map((b, i) => b ^ m[i]));
  }

  g.GarageCrypto = { hex, unhex, b64url, unb64url, hmacKey, command, open, seal, maskKey, enc, dec };
})(typeof window !== 'undefined' ? window : globalThis);
