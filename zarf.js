// Nova merkezi uçtan uca zarf, sürüm 1 (docs/bulut-merkez-tasarim.md, "Zarf").
// Yalnız WebCrypto (crypto.subtle): aynı dosya tarayıcıda (telefon sayfası) ve Node 24'te (sınamalar, masa istemcisi)
// çalışır. Dış kitaplık yok.
//
// Takım: P-256 ECDH (geçici-sabit, arabanın sabit anahtarına) + HKDF-SHA256 + AES-256-GCM; gönderen cihaz zarfı
// P-256 ECDSA-SHA256 ile imzalar (imza r||s, 64 bayt). Merkez hiçbirini açamaz ve taklit edemez.
//
// Komut AAD'si (ikili, her alan 2 bayt büyük-sonlu uzunluk + bayt):
//   "NOVA-MZ1" | 0x01 | gonderen | cihazParmak(16) | aracParmak(16) | sayac(u64) | zaman(u64 ms) | omur(u32 sn) | id | epub(65)
// salt = SHA-256(AAD); Z = ECDH(e, araba).x; kK = HKDF(Z, salt, "nova-mz1 komut"), kY = HKDF(Z, salt, "nova-mz1 yanit")
// sifre = AES-GCM(kK, nonce, düz, AAD); imza = ECDSA_cihaz(AAD | nonce | sifre)
// Yanıt AAD'si: "NOVA-MZ1" | 0x02 | id | gonderen | cihazParmak | aracParmak | sira(u64); sifre = AES-GCM(kY, nonce, düz, AAD)

export const SURUM = 1;
const ETIKET = new TextEncoder().encode("NOVA-MZ1");
export const GONDEREN = /^[a-z0-9-]{1,32}$/;
export const KOMUT_ID = /^[A-Za-z0-9_-]{16,64}$/;
export const EN_COK_DUZ = 12288;
const KOVA = 256;
const EN_BUYUK_SAYI = Number.MAX_SAFE_INTEGER;
const ECDH = { name: "ECDH", namedCurve: "P-256" };
const ECDSA = { name: "ECDSA", namedCurve: "P-256" };

const sc = () => globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

// ---------- yardımcılar ----------
export function b64u(b) {
  let s = "";
  const u = b instanceof Uint8Array ? b : new Uint8Array(b);
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function b64uCoz(s) {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error("b64");
  const t = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const ham = atob(t);
  const u = new Uint8Array(ham.length);
  for (let i = 0; i < ham.length; i++) u[i] = ham.charCodeAt(i);
  return u;
}
export const hex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
function birlestir(...parcalar) {
  const n = parcalar.reduce((t, p) => t + p.length, 0);
  const o = new Uint8Array(n);
  let i = 0;
  for (const p of parcalar) {
    o.set(p, i);
    i += p.length;
  }
  return o;
}
function lp(b) {
  if (b.length > 0xffff) throw new Error("alan");
  return birlestir(new Uint8Array([b.length >> 8, b.length & 0xff]), b);
}
function u64(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("sayi");
  const o = new Uint8Array(8);
  let x = BigInt(n);
  for (let i = 7; i >= 0; i--) {
    o[i] = Number(x & 0xffn);
    x >>= 8n;
  }
  return o;
}
function u32(n) {
  if (!Number.isSafeInteger(n) || n < 0 || n > 0xffffffff) throw new Error("sayi");
  return new Uint8Array([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
}
const sha256 = async (b) => new Uint8Array(await sc().digest("SHA-256", b));
/** Açık anahtarın parmak izi: SHA-256(65 baytlık ham nokta)'nın ilk 16 baytı. */
export async function parmak(acikHam) {
  return (await sha256(acikHam)).slice(0, 16);
}
/** Ekranda karşılaştırmak için: 32 onaltılık karakter, dörderli gruplar. */
export const parmakYazi = (p) => hex(p).match(/.{4}/g).join(" ");

export function rastgeleId() {
  return b64u(globalThis.crypto.getRandomValues(new Uint8Array(18)));
}
/** Düz metni 256 baytlık kovalara boşlukla doldurur (boyut yalnız kova olarak görünsün). JSON sondaki boşluğu yok sayar. */
function doldur(json) {
  const b = enc.encode(json);
  if (b.length > EN_COK_DUZ) throw new Error("cok-uzun");
  const hedef = Math.max(KOVA, Math.ceil(b.length / KOVA) * KOVA);
  const o = new Uint8Array(hedef).fill(0x20);
  o.set(b);
  return o;
}

// ---------- anahtarlar ----------
/** Cihazın uzun ömürlü imza anahtarı. Tarayıcıda özel anahtar çıkarılamaz (IndexedDB'de CryptoKey olarak durur). */
export async function cihazAnahtariUret(cikarilabilir = false) {
  const k = await sc().generateKey(ECDSA, cikarilabilir, ["sign", "verify"]);
  return { ozel: k.privateKey, acikHam: new Uint8Array(await sc().exportKey("raw", k.publicKey)) };
}
/** Arabanın uzun ömürlü ECDH anahtarı (yalnız sınamada; gerçek araba anahtarını kendi üretir). */
export async function aracAnahtariUret() {
  const k = await sc().generateKey(ECDH, true, ["deriveBits"]);
  return {
    ozel: k.privateKey,
    acikHam: new Uint8Array(await sc().exportKey("raw", k.publicKey)),
    pkcs8: new Uint8Array(await sc().exportKey("pkcs8", k.privateKey)),
  };
}
export const aracOzelAl = (pkcs8) => sc().importKey("pkcs8", pkcs8, ECDH, false, ["deriveBits"]);
export const cihazOzelAl = (pkcs8, cikarilabilir = false) => sc().importKey("pkcs8", pkcs8, ECDSA, cikarilabilir, ["sign"]);
const ecdhAcik = (ham) => sc().importKey("raw", noktaDenetle(ham), ECDH, true, []);
const ecdsaAcik = (ham) => sc().importKey("raw", noktaDenetle(ham), ECDSA, true, ["verify"]);
function noktaDenetle(ham) {
  if (!(ham instanceof Uint8Array) || ham.length !== 65 || ham[0] !== 4) throw new Error("nokta");
  return ham;
}

/** Eşleştirme metinleri: masada elden ele (merkezden asla geçmez). */
export const aracMetni = (acikHam) => `nova-arac:${b64u(acikHam)}`;
export const cihazMetni = (ad, acikHam) => `nova-cihaz:${ad}:${b64u(acikHam)}`;
export function aracMetniCoz(m) {
  const r = /^nova-arac:([A-Za-z0-9_-]{87})$/.exec(String(m).trim());
  if (!r) throw new Error("arac-metni");
  return noktaDenetle(b64uCoz(r[1]));
}

// ---------- türetme ----------
async function anahtarlar(z, aad, cikarilabilir) {
  const ikm = await sc().importKey("raw", z, "HKDF", false, ["deriveKey"]);
  const salt = await sha256(aad);
  const tur = (bilgi, kullanim) =>
    sc().deriveKey({ name: "HKDF", hash: "SHA-256", salt, info: enc.encode(bilgi) }, ikm, { name: "AES-GCM", length: 256 }, cikarilabilir, kullanim);
  return { kK: await tur("nova-mz1 komut", ["encrypt", "decrypt"]), kY: await tur("nova-mz1 yanit", ["encrypt", "decrypt"]) };
}

function komutAad(z, cihazP, aracP) {
  return birlestir(
    ETIKET,
    new Uint8Array([1]),
    lp(enc.encode(z.gonderen)),
    lp(cihazP),
    lp(aracP),
    lp(u64(z.sayac)),
    lp(u64(z.zaman)),
    lp(u32(z.omur)),
    lp(enc.encode(z.id)),
    lp(b64uCoz(z.epub)),
  );
}
function yanitAad(id, gonderen, cihazP, aracP, sira) {
  return birlestir(ETIKET, new Uint8Array([2]), lp(enc.encode(id)), lp(enc.encode(gonderen)), lp(cihazP), lp(aracP), lp(u64(sira)));
}

// ---------- cihaz tarafı ----------
/**
 * Komutu mühürler. [cihaz]: {ad, ozel (ECDSA CryptoKey), acikHam}; [aracAcik]: 65 bayt.
 * [govde]: {tur:"soz", metin} | {tur:"hareket", hareket} | {tur:"hareket-koy", hareket, metin} | {tur:"hareket-sil", hareket} | {tur:"hareket-liste"}
 * Döner: {zarf, kY} — kY yanıtı açmak için saklanır (tarayıcıda çıkarılamaz).
 */
export async function komutMuhurle({ cihaz, aracAcik, govde, sayac, zaman = Date.now(), omur = 30, id = rastgeleId(), cikarilabilir = false }) {
  if (!GONDEREN.test(cihaz.ad)) throw new Error("gonderen");
  if (!KOMUT_ID.test(id)) throw new Error("id");
  if (!Number.isSafeInteger(sayac) || sayac < 1) throw new Error("sayac");
  if (!Number.isInteger(omur) || omur < 5 || omur > 3600) throw new Error("omur");
  const araba = await ecdhAcik(aracAcik);
  const e = await sc().generateKey(ECDH, true, ["deriveBits"]);
  const epub = new Uint8Array(await sc().exportKey("raw", e.publicKey));
  const zarf = { v: SURUM, gonderen: cihaz.ad, sayac, zaman, omur, id, epub: b64u(epub) };
  const aad = komutAad(zarf, await parmak(cihaz.acikHam), await parmak(aracAcik));
  const z = new Uint8Array(await sc().deriveBits({ name: "ECDH", public: araba }, e.privateKey, 256));
  const { kK, kY } = await anahtarlar(z, aad, cikarilabilir);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sifre = new Uint8Array(await sc().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, kK, doldur(JSON.stringify(govde))));
  const imza = new Uint8Array(await sc().sign({ name: "ECDSA", hash: "SHA-256" }, cihaz.ozel, birlestir(aad, nonce, sifre)));
  return { zarf: { ...zarf, nonce: b64u(nonce), sifre: b64u(sifre), imza: b64u(imza) }, kY };
}

/** Arabanın yanıtını açar. Bozuk, başka komuta ait ya da taklit yanıtta hata atar. */
export async function yanitAc({ yanit, kY, id, cihaz, aracAcik }) {
  if (!yanit || yanit.v !== SURUM || yanit.id !== id || !Number.isSafeInteger(yanit.sira) || yanit.sira < 0) throw new Error("yanit-bicim");
  const aad = yanitAad(id, cihaz.ad, await parmak(cihaz.acikHam), await parmak(aracAcik), yanit.sira);
  const duz = await sc().decrypt({ name: "AES-GCM", iv: b64uCoz(yanit.nonce), additionalData: aad }, kY, b64uCoz(yanit.sifre));
  return { sira: yanit.sira, ...JSON.parse(dec.decode(duz)) };
}

// ---------- araba tarafı (Node sınamaları ve sahte araba; gerçek araba Kotlin'de: linux/.../merkez/Zarf.kt) ----------
/** Komutu açar. [cihazlar]: ad → {rol, acikHam}. Döner {govde, kY, cihaz} ya da hata atar (neden mesajda). */
export async function komutAc({ zarf, aracOzel, aracAcik, cihazlar }) {
  const z = zarf;
  if (!z || z.v !== SURUM || typeof z.gonderen !== "string" || !GONDEREN.test(z.gonderen) || typeof z.id !== "string" || !KOMUT_ID.test(z.id)) throw new Error("bicim");
  for (const n of [z.sayac, z.zaman]) if (!Number.isSafeInteger(n) || n < 1 || n > EN_BUYUK_SAYI) throw new Error("bicim");
  if (!Number.isInteger(z.omur) || z.omur < 5 || z.omur > 3600) throw new Error("bicim");
  const c = Object.hasOwn(cihazlar, z.gonderen) ? cihazlar[z.gonderen] : null;
  if (!c) throw new Error("bilinmeyen");
  const aad = komutAad(z, await parmak(c.acikHam), await parmak(aracAcik));
  const nonce = b64uCoz(z.nonce);
  const sifre = b64uCoz(z.sifre);
  if (nonce.length !== 12) throw new Error("bicim");
  const tamam = await sc().verify({ name: "ECDSA", hash: "SHA-256" }, await ecdsaAcik(c.acikHam), b64uCoz(z.imza), birlestir(aad, nonce, sifre));
  if (!tamam) throw new Error("imza");
  const zz = new Uint8Array(await sc().deriveBits({ name: "ECDH", public: await ecdhAcik(b64uCoz(z.epub)) }, aracOzel, 256));
  const { kK, kY } = await anahtarlar(zz, aad, true);
  const duz = await sc().decrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, kK, sifre);
  return { govde: JSON.parse(dec.decode(duz)), kY, cihaz: c };
}

/** Arabanın yanıtı (Node'daki sahte araba ve vektörler için). */
export async function yanitMuhurle({ kY, id, gonderen, cihazAcik, aracAcik, sira, govde }) {
  const aad = yanitAad(id, gonderen, await parmak(cihazAcik), await parmak(aracAcik), sira);
  const nonce = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const sifre = new Uint8Array(await sc().encrypt({ name: "AES-GCM", iv: nonce, additionalData: aad }, kY, doldur(JSON.stringify(govde))));
  return { v: SURUM, id, sira, nonce: b64u(nonce), sifre: b64u(sifre) };
}

/** Bir sonraki sayaç: saklanan sayaçtan büyük ve en az şimdiki ms (saklama silinse de geri gitmez). */
export const sonrakiSayac = (onceki, simdi = Date.now()) => Math.max((onceki ?? 0) + 1, simdi);
